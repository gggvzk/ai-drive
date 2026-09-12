import crypto from 'crypto';
import { q, withTransaction } from './db.js';
import { copyObjectKey, deleteObjects } from './s3.js';

export const TAB_MYDRIVE = '__mydrive__';
export const TAB_TRASH = '__trash__';

export function joinPath(a, b) {
  return a ? `${a}/${b}` : b;
}
export function isTrash(p) {
  return p === TAB_TRASH || p.startsWith(TAB_TRASH + '/');
}
export function newR2Key(userId) {
  return `u${userId}/${crypto.randomUUID()}`;
}

/** DB row -> API shape */
function toApiItem(row) {
  return {
    fullPath: row.full_path,
    name: row.name,
    type: row.type,
    path: row.parent_path,
    size: Number(row.size) || 0,
    mimeType: row.mime_type || undefined,
    originalPath: row.original_path === null ? undefined : row.original_path,
    createdAt: row.created_at,
    modifiedAt: row.updated_at,
    r2Key: row.r2_key || undefined,
  };
}

export async function getItem(userId, fullPath) {
  const rows = await q('SELECT * FROM items WHERE user_id=? AND full_path=? LIMIT 1', [userId, fullPath]);
  return rows[0] ? toApiItem(rows[0]) : null;
}

export async function getItemRaw(userId, fullPath) {
  const rows = await q('SELECT * FROM items WHERE user_id=? AND full_path=? LIMIT 1', [userId, fullPath]);
  return rows[0] || null;
}

/** 直下の子要素一覧 + フォルダは再帰的な size/count を付与 (元クライアント実装のロジックを移植) */
export async function listChildren(userId, parentPath) {
  const children = await q(
    'SELECT * FROM items WHERE user_id=? AND parent_path=? ORDER BY (type=\'folder\') DESC, name ASC',
    [userId, parentPath]
  );
  const folders = children.filter(c => c.type === 'folder');
  if (folders.length) {
    // 各フォルダ配下（再帰）のファイル合計サイズ・件数
    for (const f of folders) {
      const [agg] = await q(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(size),0) AS sz FROM items
         WHERE user_id=? AND type='file' AND (parent_path=? OR parent_path LIKE ?)`,
        [userId, f.full_path, f.full_path + '/%']
      );
      f.folderCount = Number(agg.cnt) || 0;
      f.folderSize = Number(agg.sz) || 0;
    }
  }
  return children.map(c => {
    const it = toApiItem(c);
    if (c.type === 'folder') { it.folderCount = c.folderCount || 0; it.folderSize = c.folderSize || 0; }
    return it;
  });
}

export async function searchItems(userId, keyword) {
  const like = `%${keyword}%`;
  const rows = await q(
    `SELECT * FROM items WHERE user_id=? AND LOWER(name) LIKE LOWER(?)
     AND full_path <> ? AND full_path NOT LIKE ?
     ORDER BY (type='folder') DESC, updated_at DESC`,
    [userId, like, TAB_TRASH, TAB_TRASH + '/%']
  );
  return rows.map(toApiItem);
}

/** 同名衝突を避けた保存先パスを決定 */
export async function resolveDestPath(userId, parent, name, type) {
  const init = joinPath(parent, name);
  if (!(await getItemRaw(userId, init))) return init;
  let base = name, ext = '';
  if (type === 'file') {
    const d = name.lastIndexOf('.');
    if (d > 0) { base = name.slice(0, d); ext = name.slice(d); }
  }
  for (let n = 2; n < 1000; n++) {
    const cand = joinPath(parent, `${base} (${n})${ext}`);
    if (!(await getItemRaw(userId, cand))) return cand;
  }
  return joinPath(parent, `${name}_${Date.now()}`);
}

export async function ensureFolder(userId, fp, conn = null) {
  if (!fp) return;
  const runner = conn ? (sql, params) => conn.query(sql, params).then(([r]) => r) : q;
  const existing = await runner('SELECT id FROM items WHERE user_id=? AND full_path=? LIMIT 1', [userId, fp]);
  if (existing.length) return;
  const parts = fp.split('/');
  const name = parts.pop();
  const par = parts.join('/');
  await ensureFolder(userId, par, conn);
  await runner(
    `INSERT INTO items (user_id, full_path, name, type, parent_path, size) VALUES (?,?,?,'folder',?,0)`,
    [userId, fp, name, par]
  );
}

export async function createFolder(userId, parentPath, name) {
  const fp = joinPath(parentPath, name);
  if (await getItemRaw(userId, fp)) return { ok: false, error: 'duplicate' };
  await q(
    `INSERT INTO items (user_id, full_path, name, type, parent_path, size) VALUES (?,?,?,'folder',?,0)`,
    [userId, fp, name, parentPath]
  );
  return { ok: true, item: await getItem(userId, fp) };
}

/** 再帰的に完全削除（R2オブジェクトも削除） */
export async function deleteRecursive(userId, item) {
  if (item.type === 'folder') {
    const rows = await q(
      `SELECT * FROM items WHERE user_id=? AND (full_path=? OR full_path LIKE ?)`,
      [userId, item.fullPath, item.fullPath + '/%']
    );
    const keys = rows.filter(r => r.type === 'file' && r.r2_key).map(r => r.r2_key);
    await deleteObjects(keys);
    await q(`DELETE FROM items WHERE user_id=? AND (full_path=? OR full_path LIKE ?)`,
      [userId, item.fullPath, item.fullPath + '/%']);
  } else {
    const row = await getItemRaw(userId, item.fullPath);
    if (row?.r2_key) await deleteObjects([row.r2_key]);
    await q('DELETE FROM items WHERE user_id=? AND full_path=?', [userId, item.fullPath]);
  }
}

export async function deleteBulk(userId, items) {
  const keysToDelete = [];
  const pathConds = [];
  for (const item of items) {
    if (item.type === 'folder') {
      const rows = await q(
        `SELECT * FROM items WHERE user_id=? AND (full_path=? OR full_path LIKE ?)`,
        [userId, item.fullPath, item.fullPath + '/%']
      );
      for (const r of rows) if (r.type === 'file' && r.r2_key) keysToDelete.push(r.r2_key);
      pathConds.push(['(full_path=? OR full_path LIKE ?)', [item.fullPath, item.fullPath + '/%']]);
    } else {
      const row = await getItemRaw(userId, item.fullPath);
      if (row?.r2_key) keysToDelete.push(row.r2_key);
      pathConds.push(['full_path=?', [item.fullPath]]);
    }
  }
  await deleteObjects(keysToDelete);
  for (const [cond, params] of pathConds) {
    await q(`DELETE FROM items WHERE user_id=? AND ${cond}`, [userId, ...params]);
  }
}

/**
 * oldRoot 以下のツリーを newRoot にコピーする。
 * duplicateData=true の場合、R2オブジェクトも複製する（本当のコピー）。
 * duplicateData=false の場合、R2キーをそのまま引き継ぐ（move の前半、後で旧レコードを消す想定）。
 */
export async function copyTree(userId, oldRoot, newRoot, duplicateData = true) {
  const rootRow = await getItemRaw(userId, oldRoot);
  if (!rootRow) return;
  const newParent = newRoot.includes('/') ? newRoot.split('/').slice(0, -1).join('/') : '';
  const newName = newRoot.split('/').pop();

  if (rootRow.type === 'folder') {
    await q(
      `INSERT INTO items (user_id, full_path, name, type, parent_path, size, original_path)
       VALUES (?,?,?,'folder',?,0,NULL)`,
      [userId, newRoot, newName, newParent]
    );
    const children = await q(
      `SELECT * FROM items WHERE user_id=? AND full_path LIKE ? ORDER BY LENGTH(full_path) ASC`,
      [userId, oldRoot + '/%']
    );
    for (const m of children) {
      const rel = m.full_path.slice(oldRoot.length + 1);
      const nfp = newRoot + '/' + rel;
      const np = nfp.includes('/') ? nfp.split('/').slice(0, -1).join('/') : '';
      let newKey = null;
      if (m.type === 'file' && m.r2_key) {
        newKey = duplicateData ? newR2Key(userId) : m.r2_key;
        if (duplicateData) await copyObjectKey(m.r2_key, newKey);
      }
      await q(
        `INSERT INTO items (user_id, full_path, name, type, parent_path, size, mime_type, r2_key, original_path)
         VALUES (?,?,?,?,?,?,?,?,NULL)`,
        [userId, nfp, m.name, m.type, np, m.size, m.mime_type, newKey]
      );
    }
  } else {
    let newKey = null;
    if (rootRow.r2_key) {
      newKey = duplicateData ? newR2Key(userId) : rootRow.r2_key;
      if (duplicateData) await copyObjectKey(rootRow.r2_key, newKey);
    }
    await q(
      `INSERT INTO items (user_id, full_path, name, type, parent_path, size, mime_type, r2_key, original_path)
       VALUES (?,?,?,?,?,?,?,?,NULL)`,
      [userId, newRoot, newName, rootRow.type, newParent, rootRow.size, rootRow.mime_type, newKey]
    );
  }
}

/** ゴミ箱へ移動（実質: コピー(データそのまま引き継ぎ) + 元を削除 = move） */
export async function moveToTrash(userId, item) {
  const dp = await resolveDestPath(userId, TAB_TRASH, item.name, item.type);
  const dn = dp.split('/').pop();
  await copyTree(userId, item.fullPath, dp, false);
  await q('UPDATE items SET name=?, parent_path=?, original_path=? WHERE user_id=? AND full_path=?',
    [dn, TAB_TRASH, item.path, userId, dp]);
  await deleteMetaOnly(userId, item);
  return dp;
}

/** メタデータのみ削除（R2オブジェクトは削除しない: move操作の後半で使用） */
export async function deleteMetaOnly(userId, item) {
  if (item.type === 'folder') {
    await q(`DELETE FROM items WHERE user_id=? AND (full_path=? OR full_path LIKE ?)`,
      [userId, item.fullPath, item.fullPath + '/%']);
  } else {
    await q('DELETE FROM items WHERE user_id=? AND full_path=?', [userId, item.fullPath]);
  }
}

export async function restoreItem(userId, item) {
  const orig = item.originalPath !== undefined ? item.originalPath : '';
  const dp = await resolveDestPath(userId, orig, item.name, item.type);
  const dn = dp.split('/').pop();
  await copyTree(userId, item.fullPath, dp, false);
  await q('UPDATE items SET name=?, parent_path=?, original_path=NULL WHERE user_id=? AND full_path=?',
    [dn, orig, userId, dp]);
  await deleteMetaOnly(userId, item);
  return dp;
}

export async function renameFile(userId, item, newName) {
  const newFp = joinPath(item.path, newName);
  if (await getItemRaw(userId, newFp)) return { ok: false, error: 'duplicate' };
  await q('UPDATE items SET full_path=?, name=? WHERE user_id=? AND full_path=?',
    [newFp, newName, userId, item.fullPath]);
  return { ok: true, item: await getItem(userId, newFp) };
}

export async function renameFolder(userId, item, newName) {
  const newFp = joinPath(item.path, newName);
  if (await getItemRaw(userId, newFp)) return { ok: false, error: 'duplicate' };
  const oldFp = item.fullPath;
  const children = await q(`SELECT * FROM items WHERE user_id=? AND full_path LIKE ?`, [userId, oldFp + '/%']);
  for (const m of children) {
    const nc = newFp + m.full_path.slice(oldFp.length);
    const np = nc.includes('/') ? nc.split('/').slice(0, -1).join('/') : '';
    await q('UPDATE items SET full_path=?, parent_path=? WHERE user_id=? AND full_path=?',
      [nc, np, userId, m.full_path]);
  }
  await q('UPDATE items SET full_path=?, name=?, parent_path=? WHERE user_id=? AND full_path=?',
    [newFp, newName, item.path, userId, oldFp]);
  return { ok: true, item: await getItem(userId, newFp) };
}

export async function clearUnderPath(userId, rootPath) {
  const rows = await q(
    `SELECT * FROM items WHERE user_id=? AND (parent_path=? OR parent_path LIKE ? OR full_path LIKE ?)`,
    [userId, rootPath, rootPath + '/%', rootPath + '/%']
  );
  const keys = rows.filter(r => r.type === 'file' && r.r2_key).map(r => r.r2_key);
  await deleteObjects(keys);
  await q(
    `DELETE FROM items WHERE user_id=? AND (parent_path=? OR parent_path LIKE ? OR full_path LIKE ?)`,
    [userId, rootPath, rootPath + '/%', rootPath + '/%']
  );
  return rows.length;
}

export async function emptyTrash(userId) {
  return clearUnderPath(userId, TAB_TRASH);
}

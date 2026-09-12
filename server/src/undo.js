import { q, withTransaction } from './db.js';

const MAX_HISTORY = 30;

/** roots配下(自分自身含む)の全行をスナップショット（重複排除） */
async function snapshotRoots(userId, roots) {
  const seen = new Map();
  for (const root of roots) {
    if (root === undefined || root === null) continue;
    const rows = await q(
      `SELECT * FROM items WHERE user_id=? AND (full_path=? OR full_path LIKE ?)`,
      [userId, root, root + '/%']
    );
    for (const r of rows) seen.set(r.full_path, r);
  }
  return [...seen.values()];
}

async function applySnapshotSide(userId, roots, rows) {
  // 対象roots配下を一旦削除してから、スナップショット行を再挿入
  for (const root of roots) {
    if (root === undefined || root === null) continue;
    await q(`DELETE FROM items WHERE user_id=? AND (full_path=? OR full_path LIKE ?)`,
      [userId, root, root + '/%']);
  }
  for (const r of rows) {
    await q(
      `INSERT INTO items (user_id, full_path, name, type, parent_path, size, mime_type, r2_key, original_path, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [userId, r.full_path, r.name, r.type, r.parent_path, r.size, r.mime_type, r.r2_key, r.original_path, r.created_at]
    );
  }
}

/**
 * 可逆な操作を記録付きで実行する。
 * roots: この操作で変化しうる full_path のリスト（操作前・操作後の両方の在り得る位置を含める）
 * mutateFn: 実際にDB変更を行う非同期関数
 *
 * 注意: 完全削除・ゴミ箱を空にする等、R2オブジェクトを物理削除する操作は
 * このヘルパーを使わない（=undo対象外）。
 */
export async function recordUndoable(userId, description, roots, mutateFn) {
  const before = await snapshotRoots(userId, roots);
  const result = await mutateFn();
  const after = await snapshotRoots(userId, roots);

  await q('INSERT INTO undo_log (user_id, kind, description, payload) VALUES (?,?,?,?)',
    [userId, 'undo', description, JSON.stringify({ roots, before, after })]);
  // 新しい操作が記録されたら redo 履歴は無効化
  await q('DELETE FROM undo_log WHERE user_id=? AND kind=?', [userId, 'redo']);
  await trimHistory(userId, 'undo');
  return result;
}

async function trimHistory(userId, kind) {
  const rows = await q('SELECT id FROM undo_log WHERE user_id=? AND kind=? ORDER BY id DESC', [userId, kind]);
  if (rows.length > MAX_HISTORY) {
    const idsToDelete = rows.slice(MAX_HISTORY).map(r => r.id);
    await q(`DELETE FROM undo_log WHERE id IN (${idsToDelete.map(() => '?').join(',')})`, idsToDelete);
  }
}

// mysql2 は JSON 型カラムを自動的にJSオブジェクトへパースして返すため、
// 既にオブジェクトの場合は JSON.parse をスキップする（文字列の場合のみパース）。
function parsePayload(p) {
  return typeof p === 'string' ? JSON.parse(p) : p;
}
// INSERT時は常に文字列化しておく（mysql2は文字列/オブジェクトどちらのbind値でもJSON列に書き込めるが、
// ここでは明示的に文字列で統一する）
function stringifyPayload(p) {
  return typeof p === 'string' ? p : JSON.stringify(p);
}

export async function performUndo(userId) {
  const rows = await q('SELECT * FROM undo_log WHERE user_id=? AND kind=? ORDER BY id DESC LIMIT 1', [userId, 'undo']);
  if (!rows.length) return { ok: false, error: 'nothing_to_undo' };
  const entry = rows[0];
  const payload = parsePayload(entry.payload);
  await applySnapshotSide(userId, payload.roots, payload.before);
  await q('DELETE FROM undo_log WHERE id=?', [entry.id]);
  await q('INSERT INTO undo_log (user_id, kind, description, payload) VALUES (?,?,?,?)',
    [userId, 'redo', entry.description, stringifyPayload(entry.payload)]);
  await trimHistory(userId, 'redo');
  return { ok: true, description: entry.description };
}

export async function performRedo(userId) {
  const rows = await q('SELECT * FROM undo_log WHERE user_id=? AND kind=? ORDER BY id DESC LIMIT 1', [userId, 'redo']);
  if (!rows.length) return { ok: false, error: 'nothing_to_redo' };
  const entry = rows[0];
  const payload = parsePayload(entry.payload);
  await applySnapshotSide(userId, payload.roots, payload.after);
  await q('DELETE FROM undo_log WHERE id=?', [entry.id]);
  await q('INSERT INTO undo_log (user_id, kind, description, payload) VALUES (?,?,?,?)',
    [userId, 'undo', entry.description, stringifyPayload(entry.payload)]);
  await trimHistory(userId, 'undo');
  return { ok: true, description: entry.description };
}

import express from 'express';
import multer from 'multer';
import AdmZip from 'adm-zip';
import { q } from '../db.js';
import { requireAuth } from '../auth.js';
import { getObjectBuffer, putObject, deleteObjects } from '../s3.js';
import { recordUndoable } from '../undo.js';
import {
  TAB_TRASH, joinPath, isTrash, newR2Key,
  getItem, getItemRaw, listChildren, searchItems, resolveDestPath,
  ensureFolder, createFolder, deleteRecursive, deleteBulk, copyTree,
  moveToTrash, restoreItem, renameFile, renameFolder, clearUnderPath, emptyTrash,
} from '../itemsService.js';
import { autoWrapAsync } from '../asyncHandler.js';

const router = autoWrapAsync(express.Router());
router.use(requireAuth);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 512 * 1024 * 1024 } });

function mimeOf(name) {
  const e = (name.split('.').pop() || '').toLowerCase();
  const m = { html: 'text/html', css: 'text/css', js: 'application/javascript', json: 'application/json', txt: 'text/plain', pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', mp4: 'video/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', zip: 'application/zip', py: 'text/x-python', md: 'text/markdown', csv: 'text/csv' };
  return m[e] || 'application/octet-stream';
}

// ===== 一覧 =====
router.get('/', async (req, res) => {
  const path = req.query.path || '';
  const items = await listChildren(req.user.id, path);
  res.json({ items });
});

// ===== 検索（全タブ、ゴミ箱除外） =====
router.get('/search', async (req, res) => {
  const query = (req.query.q || '').trim();
  if (!query) return res.json({ items: [] });
  const items = await searchItems(req.user.id, query);
  res.json({ items });
});

// ===== ストレージ情報（現フォルダ集計はクライアント側でも計算可、参考APIとして提供） =====

// ===== フォルダ作成 =====
router.post('/folder', async (req, res) => {
  const { parentPath, name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'name_required' });
  const result = await recordUndoable(req.user.id, 'フォルダ作成', [joinPath(parentPath || '', name.trim())], async () => {
    return createFolder(req.user.id, parentPath || '', name.trim());
  });
  if (!result.ok) return res.status(409).json({ error: result.error });
  res.json({ item: result.item });
});

// ===== アップロード（複数ファイル対応） =====
router.post('/upload', upload.array('files', 100), async (req, res) => {
  const parentPath = req.body.parentPath || '';
  if (isTrash(parentPath)) return res.status(400).json({ error: 'cannot_upload_to_trash' });
  const files = req.files || [];
  const results = [];
  for (const f of files) {
    try {
      const fp = await resolveDestPath(req.user.id, parentPath, f.originalname, 'file');
      const name = fp.split('/').pop();
      const r2Key = newR2Key(req.user.id);
      await putObject(r2Key, f.buffer, f.mimetype || mimeOf(f.originalname));
      await q(
        `INSERT INTO items (user_id, full_path, name, type, parent_path, size, mime_type, r2_key)
         VALUES (?,?,?,'file',?,?,?,?)`,
        [req.user.id, fp, name, parentPath, f.size, f.mimetype || mimeOf(f.originalname), r2Key]
      );
      results.push({ ok: true, name, fullPath: fp });
    } catch (e) {
      results.push({ ok: false, name: f.originalname, error: e.message });
    }
  }
  res.json({ results });
});

// ===== ダウンロード（単一ファイル） =====
router.get('/download', async (req, res) => {
  const fp = req.query.path;
  if (!fp) return res.status(400).json({ error: 'path_required' });
  const row = await getItemRaw(req.user.id, fp);
  if (!row || row.type !== 'file' || !row.r2_key) return res.status(404).json({ error: 'not_found' });
  try {
    const buf = await getObjectBuffer(row.r2_key);
    res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(row.name)}"`);
    res.send(buf);
  } catch (e) {
    res.status(500).json({ error: 'download_failed', message: e.message });
  }
});

// ===== フォルダをZIPでダウンロード =====
router.get('/download-zip', async (req, res) => {
  const fp = req.query.path;
  if (!fp) return res.status(400).json({ error: 'path_required' });
  const root = await getItemRaw(req.user.id, fp);
  if (!root) return res.status(404).json({ error: 'not_found' });
  const rows = await q(
    `SELECT * FROM items WHERE user_id=? AND type='file' AND (parent_path=? OR parent_path LIKE ?)`,
    [req.user.id, fp, fp + '/%']
  );
  const zip = new AdmZip();
  for (const r of rows) {
    if (!r.r2_key) continue;
    const buf = await getObjectBuffer(r.r2_key);
    const rel = r.full_path.substring(fp.length + 1);
    zip.addFile(rel, buf);
  }
  const buf = zip.toBuffer();
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(root.name)}.zip"`);
  res.send(buf);
});

// ===== 名前変更 =====
router.post('/rename', async (req, res) => {
  const { path: fp, newName } = req.body;
  const item = await getItem(req.user.id, fp);
  if (!item) return res.status(404).json({ error: 'not_found' });
  const newFp = joinPath(item.path, newName);
  const result = await recordUndoable(req.user.id, '名前変更', [fp, newFp], async () => {
    return item.type === 'folder'
      ? renameFolder(req.user.id, item, newName)
      : renameFile(req.user.id, item, newName);
  });
  if (!result.ok) return res.status(409).json({ error: result.error });
  res.json({ item: result.item });
});

// ===== ゴミ箱へ移動 =====
router.post('/trash', async (req, res) => {
  const { path: fp } = req.body;
  const item = await getItem(req.user.id, fp);
  if (!item) return res.status(404).json({ error: 'not_found' });
  const destParent = TAB_TRASH;
  let dp;
  const result = await recordUndoable(req.user.id, 'ゴミ箱へ移動', [fp, destParent + '/*'], async () => {
    dp = await moveToTrash(req.user.id, item);
    return dp;
  });
  res.json({ ok: true, newPath: result });
});

// ===== 一括ゴミ箱移動 =====
router.post('/trash-bulk', async (req, res) => {
  const { paths } = req.body;
  if (!Array.isArray(paths) || !paths.length) return res.status(400).json({ error: 'paths_required' });
  const items = [];
  for (const p of paths) { const it = await getItem(req.user.id, p); if (it) items.push(it); }
  const roots = [...paths, TAB_TRASH + '/*'];
  const result = await recordUndoable(req.user.id, '一括ゴミ箱移動', roots, async () => {
    let done = 0;
    for (const it of items) { await moveToTrash(req.user.id, it); done++; }
    return done;
  });
  res.json({ ok: true, count: result });
});

// ===== 復元 =====
router.post('/restore', async (req, res) => {
  const { path: fp } = req.body;
  const item = await getItem(req.user.id, fp);
  if (!item) return res.status(404).json({ error: 'not_found' });
  const roots = [fp, (item.originalPath || '') + '/*'];
  const result = await recordUndoable(req.user.id, '復元', roots, async () => {
    return restoreItem(req.user.id, item);
  });
  res.json({ ok: true, newPath: result });
});

router.post('/restore-bulk', async (req, res) => {
  const { paths } = req.body;
  if (!Array.isArray(paths) || !paths.length) return res.status(400).json({ error: 'paths_required' });
  const items = [];
  for (const p of paths) { const it = await getItem(req.user.id, p); if (it) items.push(it); }
  const roots = [TAB_TRASH + '/*', ...items.map(it => (it.originalPath || '') + '/*')];
  let ok = 0;
  await recordUndoable(req.user.id, '一括復元', roots, async () => {
    for (const it of items) { try { await restoreItem(req.user.id, it); ok++; } catch (e) {} }
  });
  res.json({ ok: true, count: ok });
});

// ===== 完全削除（undo対象外: R2実体を削除するため元に戻せない） =====
router.post('/delete-permanent', async (req, res) => {
  const { path: fp } = req.body;
  const item = await getItem(req.user.id, fp);
  if (!item) return res.status(404).json({ error: 'not_found' });
  await deleteRecursive(req.user.id, item);
  res.json({ ok: true });
});

router.post('/delete-permanent-bulk', async (req, res) => {
  const { paths } = req.body;
  if (!Array.isArray(paths) || !paths.length) return res.status(400).json({ error: 'paths_required' });
  const items = [];
  for (const p of paths) { const it = await getItem(req.user.id, p); if (it) items.push(it); }
  await deleteBulk(req.user.id, items);
  res.json({ ok: true, count: items.length });
});

// ===== ゴミ箱を空にする（undo対象外） =====
router.post('/empty-trash', async (req, res) => {
  const count = await emptyTrash(req.user.id);
  res.json({ ok: true, count });
});

// ===== フォルダ内 / タブ内を空にする（undo対象外） =====
router.post('/clear', async (req, res) => {
  const { rootPath } = req.body;
  if (rootPath === undefined) return res.status(400).json({ error: 'rootPath_required' });
  const count = await clearUnderPath(req.user.id, rootPath);
  res.json({ ok: true, count });
});

// ===== ZIP圧縮（単一ファイル） =====
router.post('/zip', async (req, res) => {
  const { path: fp } = req.body;
  const item = await getItemRaw(req.user.id, fp);
  if (!item || item.type !== 'file' || !item.r2_key) return res.status(404).json({ error: 'not_found' });
  const buf = await getObjectBuffer(item.r2_key);
  const zip = new AdmZip();
  zip.addFile(item.name, buf);
  const zipBuf = zip.toBuffer();
  const zipName = item.name + '.zip';
  const destPath = joinPath(item.parent_path, zipName);
  if (await getItemRaw(req.user.id, destPath)) return res.status(409).json({ error: 'duplicate' });
  const r2Key = newR2Key(req.user.id);
  await putObject(r2Key, zipBuf, 'application/zip');
  await recordUndoable(req.user.id, 'ZIP圧縮', [destPath], async () => {
    await q(
      `INSERT INTO items (user_id, full_path, name, type, parent_path, size, mime_type, r2_key)
       VALUES (?,?,?,'file',?,?,?,?)`,
      [req.user.id, destPath, zipName, item.parent_path, zipBuf.length, 'application/zip', r2Key]
    );
  });
  res.json({ ok: true, item: await getItem(req.user.id, destPath) });
});

// ===== ZIP解凍 =====
router.post('/unzip', async (req, res) => {
  const { path: fp } = req.body;
  const item = await getItemRaw(req.user.id, fp);
  if (!item || item.type !== 'file' || !item.r2_key) return res.status(404).json({ error: 'not_found' });
  const buf = await getObjectBuffer(item.r2_key);
  const zip = new AdmZip(buf);
  const entries = zip.getEntries();
  const folderName = item.name.replace(/\.zip$/i, '');
  const dest = joinPath(item.parent_path, folderName);

  const roots = [dest + '/*'];
  let count = 0;
  await recordUndoable(req.user.id, 'ZIP解凍', roots, async () => {
    await ensureFolder(req.user.id, dest);
    for (const en of entries) {
      const entryName = en.entryName;
      if (en.isDirectory) {
        await ensureFolder(req.user.id, joinPath(dest, entryName.replace(/\/$/, '')));
        continue;
      }
      const relFp = joinPath(dest, entryName);
      const par = relFp.includes('/') ? relFp.split('/').slice(0, -1).join('/') : dest;
      if (par && par !== dest) await ensureFolder(req.user.id, par);
      const n = entryName.split('/').pop();
      const data = en.getData();
      const r2Key = newR2Key(req.user.id);
      await putObject(r2Key, data, mimeOf(n));
      await q(
        `INSERT INTO items (user_id, full_path, name, type, parent_path, size, mime_type, r2_key)
         VALUES (?,?,?,'file',?,?,?,?)`,
        [req.user.id, relFp, n, par || dest, data.length, mimeOf(n), r2Key]
      );
      count++;
    }
  });
  res.json({ ok: true, count });
});

export default router;

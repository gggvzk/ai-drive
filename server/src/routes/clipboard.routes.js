import express from 'express';
import crypto from 'crypto';
import { q } from '../db.js';
import { requireAuth } from '../auth.js';
import { recordUndoable } from '../undo.js';
import {
  joinPath, newR2Key, getItem, getItemRaw, resolveDestPath,
  copyTree, deleteMetaOnly,
} from '../itemsService.js';
import { copyObjectKey } from '../s3.js';
import { autoWrapAsync } from '../asyncHandler.js';

const router = autoWrapAsync(express.Router());
router.use(requireAuth);

function clipUniqueName(name, type, existingNames) {
  let base = name, ext = '';
  if (type === 'file') {
    const d = name.lastIndexOf('.');
    if (d > 0) { base = name.slice(0, d); ext = name.slice(d); }
  }
  if (!existingNames.has(name)) return name;
  for (let n = 2; n < 1000; n++) {
    const cand = `${base} (${n})${ext}`;
    if (!existingNames.has(cand)) return cand;
  }
  return name + '_' + Date.now();
}

// クリップボードへコピー追加（データ実体はDBに複製せず、元のfull_pathを参照するスナップショットのみ保持）
router.get('/', async (req, res) => {
  const rows = await q('SELECT id, op, name, type, source_path, size, created_at FROM clipboard_items WHERE user_id=? ORDER BY created_at ASC', [req.user.id]);
  res.json({ clipboard: rows.map(r => ({ id: r.id, op: r.op, name: r.name, type: r.type, sourcePath: r.source_path, size: Number(r.size) })) });
});

router.post('/add', async (req, res) => {
  const { path: fp, op } = req.body; // op: 'copy' | 'cut'
  const item = await getItem(req.user.id, fp);
  if (!item) return res.status(404).json({ error: 'not_found' });

  const existing = await q('SELECT name FROM clipboard_items WHERE user_id=?', [req.user.id]);
  const uniqueName = clipUniqueName(item.name, item.type, new Set(existing.map(e => e.name)));
  const id = fp + '_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex');

  await q(
    'INSERT INTO clipboard_items (id, user_id, op, name, type, source_path, size, snapshot) VALUES (?,?,?,?,?,?,?,?)',
    [id, req.user.id, op, uniqueName, item.type, fp, item.size, JSON.stringify(item)]
  );

  if (op === 'cut') {
    // 切り取り: ソースを削除（データはR2に残すため、後で参照できるように full_path を snapshot に保持済み。
    // 実運用では cut は「移動待ち」状態。ここでは即時に削除してしまうと元データが消えるため、
    // cut したアイテムは「一旦隔離領域へ移動」してから、ペースト時に確定移動する。
    // シンプルさのため、cutの場合はここでアイテムそのものを削除せず、ペースト実行時に移動処理を行う。
  }
  res.json({ ok: true, id });
});

router.delete('/:id', async (req, res) => {
  await q('DELETE FROM clipboard_items WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
  res.json({ ok: true });
});

router.post('/clear', async (req, res) => {
  await q('DELETE FROM clipboard_items WHERE user_id=?', [req.user.id]);
  res.json({ ok: true });
});

// ペースト実行: 選択されたクリップボードIDを指定フォルダへ配置
router.post('/paste', async (req, res) => {
  const { ids, destPath } = req.body;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'ids_required' });

  const clips = await q(
    `SELECT * FROM clipboard_items WHERE user_id=? AND id IN (${ids.map(() => '?').join(',')})`,
    [req.user.id, ...ids]
  );

  const roots = [destPath + '/*', ...clips.map(c => c.source_path)];
  let ok = 0;
  const errors = [];

  await recordUndoable(req.user.id, 'ペースト', roots, async () => {
    for (const clip of clips) {
      try {
        const srcExists = await getItemRaw(req.user.id, clip.source_path);
        if (!srcExists) { errors.push(clip.name + ': ソースが見つかりません'); continue; }

        const dp = await resolveDestPath(req.user.id, destPath, clip.name, clip.type);
        const isCopy = clip.op === 'copy';
        await copyTree(req.user.id, clip.source_path, dp, isCopy);
        // 新しい場所の名前・parent_pathを確定（copyTreeは元の名前で作るため補正）
        const dn = dp.split('/').pop();
        await q('UPDATE items SET name=?, parent_path=? WHERE user_id=? AND full_path=?',
          [dn, destPath, req.user.id, dp]);
        if (!isCopy) {
          // cut: 元のメタデータのみ削除（R2実体は既に新パスのr2_keyへ引き継ぎ済みなので物理削除しない）
          await deleteMetaOnly(req.user.id, { fullPath: clip.source_path, type: clip.type });
        }
        ok++;
      } catch (e) {
        errors.push(clip.name + ': ' + e.message);
      }
    }
  });

  res.json({ ok: true, count: ok, errors });
});

export default router;

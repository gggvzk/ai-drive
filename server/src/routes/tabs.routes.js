import express from 'express';
import crypto from 'crypto';
import { q } from '../db.js';
import { requireAuth } from '../auth.js';
import { TAB_MYDRIVE, TAB_TRASH, clearUnderPath, deleteRecursive } from '../itemsService.js';
import { autoWrapAsync } from '../asyncHandler.js';

const router = autoWrapAsync(express.Router());
router.use(requireAuth);

router.get('/', async (req, res) => {
  const rows = await q('SELECT * FROM tabs WHERE user_id=? ORDER BY sort_order ASC', [req.user.id]);
  const tabs = [
    { id: TAB_MYDRIVE, name: 'マイドライブ', icon: '🗂️', builtIn: true },
    { id: TAB_TRASH, name: 'ゴミ箱', icon: '🗑️', builtIn: true },
    ...rows.map(t => ({ id: t.id, name: t.name, icon: t.icon, builtIn: false })),
  ];
  res.json({ tabs });
});

router.post('/', async (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'name_required' });
  const [{ cnt }] = await q('SELECT COUNT(*) as cnt FROM tabs WHERE user_id=?', [req.user.id]);
  const id = 'tab_' + Date.now() + '_' + crypto.randomBytes(4).toString('hex');
  await q('INSERT INTO tabs (id, user_id, name, icon, sort_order) VALUES (?,?,?,?,?)',
    [id, req.user.id, name.trim(), '📂', cnt]);
  res.json({ tab: { id, name: name.trim(), icon: '📂', builtIn: false } });
});

router.patch('/:id', async (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'name_required' });
  await q('UPDATE tabs SET name=? WHERE id=? AND user_id=?', [name.trim(), req.params.id, req.user.id]);
  res.json({ ok: true });
});

router.delete('/:id', async (req, res) => {
  const id = req.params.id;
  const rows = await q('SELECT id FROM tabs WHERE id=? AND user_id=?', [id, req.user.id]);
  if (!rows.length) return res.status(404).json({ error: 'not_found' });
  await deleteRecursive(req.user.id, { type: 'folder', fullPath: id });
  await q('DELETE FROM tabs WHERE id=? AND user_id=?', [id, req.user.id]);
  res.json({ ok: true });
});

// ドラッグ並び替え: order配列(タブID順)を受け取って一括更新
router.post('/reorder', async (req, res) => {
  const { order } = req.body; // [tabId, tabId, ...] ユーザータブのみ
  if (!Array.isArray(order)) return res.status(400).json({ error: 'order_required' });
  for (let i = 0; i < order.length; i++) {
    await q('UPDATE tabs SET sort_order=? WHERE id=? AND user_id=?', [i, order[i], req.user.id]);
  }
  res.json({ ok: true });
});

export default router;

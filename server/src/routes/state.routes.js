import express from 'express';
import { q } from '../db.js';
import { requireAuth } from '../auth.js';
import { autoWrapAsync } from '../asyncHandler.js';

const router = autoWrapAsync(express.Router());
router.use(requireAuth);

router.get('/', async (req, res) => {
  const rows = await q('SELECT * FROM user_state WHERE user_id=?', [req.user.id]);
  if (!rows.length) return res.json({ activeTabId: null, currentPath: null });
  res.json({ activeTabId: rows[0].active_tab_id, currentPath: rows[0].current_path });
});

router.post('/', async (req, res) => {
  const { activeTabId, currentPath } = req.body;
  await q(
    `INSERT INTO user_state (user_id, active_tab_id, current_path) VALUES (?,?,?)
     ON DUPLICATE KEY UPDATE active_tab_id=VALUES(active_tab_id), current_path=VALUES(current_path)`,
    [req.user.id, activeTabId ?? null, currentPath ?? null]
  );
  res.json({ ok: true });
});

export default router;

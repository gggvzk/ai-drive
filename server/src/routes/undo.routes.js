import express from 'express';
import { requireAuth } from '../auth.js';
import { performUndo, performRedo } from '../undo.js';
import { autoWrapAsync } from '../asyncHandler.js';

const router = autoWrapAsync(express.Router());
router.use(requireAuth);

router.post('/undo', async (req, res, next) => {
  try {
    const result = await performUndo(req.user.id);
    res.json(result);
  } catch (e) { next(e); }
});

router.post('/redo', async (req, res, next) => {
  try {
    const result = await performRedo(req.user.id);
    res.json(result);
  } catch (e) { next(e); }
});

export default router;

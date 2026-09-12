import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
dotenv.config();

import authRoutes from './routes/auth.routes.js';
import tabsRoutes from './routes/tabs.routes.js';
import itemsRoutes from './routes/items.routes.js';
import clipboardRoutes from './routes/clipboard.routes.js';
import undoRoutes from './routes/undo.routes.js';
import stateRoutes from './routes/state.routes.js';
import { optionalAuth } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.use(cors({ origin: process.env.APP_BASE_URL || true, credentials: true }));
app.use(cookieParser());
app.use(express.json({ limit: '2mb' }));

app.use('/api/auth', authRoutes);
app.use('/api/tabs', tabsRoutes);
app.use('/api/items', itemsRoutes);
app.use('/api/clipboard', clipboardRoutes);
app.use('/api/state', stateRoutes);

// 現在ログイン中のユーザー情報を軽量に返す（フロントの初期化用）
app.get('/api/session', optionalAuth, (req, res) => {
  res.json({ authenticated: !!req.user, user: req.user });
});

// undo/redo ('/api/undo', '/api/redo') — 上記の具体的なパスに一致しなかった
// リクエストのみここに到達するよう、必ず他の /api/* マウントより後ろに置く。
app.use('/api', undoRoutes);

// 静的ファイル配信（index.html, アイコン等）
const staticDir = path.join(__dirname, '..', '..', 'public');
app.use(express.static(staticDir));

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(staticDir, 'index.html'));
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'internal_error', message: err.message });
});

// 予期しない例外でプロセスが落ちてサービス停止するのを防ぐ最後の安全網。
// (本来は各ルートでtry/catchすべきだが、想定外の箇所での飛び道具的なエラーもここでログに残す)
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
});

const PORT = process.env.PORT || 8787;
app.listen(PORT, () => {
  console.log(`AI Drive server listening on port ${PORT}`);
});

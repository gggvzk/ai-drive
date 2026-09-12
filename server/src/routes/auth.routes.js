import express from 'express';
import crypto from 'crypto';
import { q } from '../db.js';
import { signToken, setAuthCookie, clearAuthCookie, requireAuth } from '../auth.js';
import { autoWrapAsync } from '../asyncHandler.js';

const router = autoWrapAsync(express.Router());

const GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID;
const GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET;
const APP_BASE_URL = process.env.APP_BASE_URL || 'http://localhost:8787';
const OAUTH_STATE_COOKIE = 'ai_drive_oauth_state';

// GitHub ログイン開始
router.get('/github', (req, res) => {
  if (!GITHUB_CLIENT_ID) {
    return res.status(500).send('GITHUB_CLIENT_ID が設定されていません（.envを確認してください）');
  }
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie(OAUTH_STATE_COOKIE, state, { httpOnly: true, sameSite: 'lax', maxAge: 10 * 60 * 1000, path: '/' });
  const redirectUri = `${APP_BASE_URL}/api/auth/github/callback`;
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', GITHUB_CLIENT_ID);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', 'read:user');
  url.searchParams.set('state', state);
  res.redirect(url.toString());
});

// GitHub コールバック
router.get('/github/callback', async (req, res) => {
  try {
    const { code, state } = req.query;
    const cookieState = req.cookies?.[OAUTH_STATE_COOKIE];
    res.clearCookie(OAUTH_STATE_COOKIE, { path: '/' });
    if (!code || !state || state !== cookieState) {
      return res.status(400).send('OAuth state 検証に失敗しました。もう一度ログインしてください。');
    }
    const redirectUri = `${APP_BASE_URL}/api/auth/github/callback`;

    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_id: GITHUB_CLIENT_ID,
        client_secret: GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: redirectUri,
      }),
    });
    const tokenJson = await tokenRes.json();
    if (!tokenJson.access_token) {
      console.error('GitHub token exchange failed', tokenJson);
      return res.status(400).send('GitHubトークンの取得に失敗しました: ' + (tokenJson.error_description || tokenJson.error || 'unknown'));
    }

    const ghUserRes = await fetch('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}`, 'User-Agent': 'ai-drive-app' },
    });
    const ghUser = await ghUserRes.json();
    if (!ghUser || !ghUser.id) {
      return res.status(400).send('GitHubユーザー情報の取得に失敗しました');
    }

    // upsert user
    const existing = await q('SELECT * FROM users WHERE github_id=? LIMIT 1', [ghUser.id]);
    let userRow;
    if (existing.length) {
      await q('UPDATE users SET username=?, display_name=?, avatar_url=? WHERE id=?',
        [ghUser.login, ghUser.name || ghUser.login, ghUser.avatar_url, existing[0].id]);
      userRow = existing[0];
    } else {
      const result = await q(
        'INSERT INTO users (github_id, username, display_name, avatar_url) VALUES (?,?,?,?)',
        [ghUser.id, ghUser.login, ghUser.name || ghUser.login, ghUser.avatar_url]
      );
      userRow = { id: result.insertId, username: ghUser.login };
    }

    const token = signToken({ id: userRow.id, username: ghUser.login });
    setAuthCookie(res, token);
    res.redirect('/');
  } catch (e) {
    console.error(e);
    res.status(500).send('ログイン処理中にエラーが発生しました: ' + e.message);
  }
});

router.post('/logout', (req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, async (req, res) => {
  const rows = await q('SELECT id, username, display_name, avatar_url FROM users WHERE id=?', [req.user.id]);
  if (!rows.length) return res.status(401).json({ error: 'not_found' });
  const u = rows[0];
  res.json({ id: u.id, username: u.username, displayName: u.display_name, avatarUrl: u.avatar_url });
});

export default router;

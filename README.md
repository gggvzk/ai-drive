# AI Drive（MySQL + Cloudflare R2 + GitHub ログイン版）

クラウド上のファイル/フォルダ管理アプリ。もともとブラウザのIndexedDBのみで動いていたものを、
**MySQLでメタデータ管理・Cloudflare R2でファイル実体を保存・GitHub OAuthでログイン**する
本格的なクライアント/サーバー構成に変更したものです。

## 構成

- `public/` — フロントエンド（静的ファイル。`index.html` + `app.js`）。Expressから配信。
- `server/` — バックエンド（Node.js + Express）。
  - MySQL: `users` / `tabs` / `items` / `clipboard_items` / `undo_log` / `user_state`
  - Cloudflare R2 (S3互換API): ファイル実体（バイナリ）を保存。SQLには `r2_key` のみ保持。
  - GitHub OAuth: ログイン。JWTをhttpOnlyクッキーに保存。

**注意**: MySQLはCloudflare Workersから直接接続できない（TCP不可）ため、
本アプリは Cloudflare Workers/Pages 単体ではなく、通常のNode.jsサーバーとして
動作します（Cloudflare R2だけはHTTPS経由のS3互換APIとして利用）。

## セットアップ

### 1. 依存関係インストール
```bash
cd server
npm install
```

### 2. 環境変数
```bash
cp .env.example .env
```
`.env` を編集し、以下を設定してください（**未設定でもコードは動きますが、実際に使うには必須です**）:

- `DB_*` — MySQL接続情報（本番用のMySQLサーバーを用意し設定してください）
- `R2_*` — Cloudflare R2 の S3 API情報（Cloudflareダッシュボード > R2 > バケット > 設定 > S3 API）
- `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` — GitHub OAuth App
  ([GitHub Developer Settings](https://github.com/settings/developers) で作成。
  Authorization callback URL は `{APP_BASE_URL}/api/auth/github/callback`)
- `JWT_SECRET` — 十分に長いランダム文字列
- `APP_BASE_URL` — 公開URL（ローカルなら `http://localhost:8787`）

### 3. DBマイグレーション
```bash
npm run migrate
```

### 4. 起動
```bash
npm start
# または開発時: npm run dev
```

`http://localhost:8787` でアプリにアクセスできます。

## ローカル開発時のR2代替（MinIO）

Cloudflare R2の実アカウントがなくても、S3互換の [MinIO](https://min.io/) をローカルで
立てて動作確認できます。

```bash
./minio server ./minio-data --address :9000 --console-address :9001
```

`.env` の `R2_ENDPOINT` を `http://127.0.0.1:9000`、アクセスキー/シークレットキーを
MinIOのルートユーザー/パスワードに設定してください。

## 機能

- タブ管理（マイドライブ / ゴミ箱 / カスタムタブ、ドラッグ並び替え）
- フォルダ作成・ファイルアップロード/ダウンロード・名前変更
- コピー / 切り取り / ペースト（クリップボードはサーバー側で管理、ユーザーごとに分離）
- ゴミ箱への移動・復元・完全削除・空にする
- ZIP圧縮・解凍（サーバー側で処理）
- 元に戻す/やり直し（直近の操作をスコープ限定でMySQLに記録。完全削除・ゴミ箱を空にする等、
  R2実体を物理削除する操作は対象外）
- 全タブ横断検索
- GitHubログイン必須。データはユーザーごとに完全分離（`user_id`で全テーブルをスコープ）

## セキュリティ・データ分離

すべてのAPIエンドポイントはログイン必須（`/api/auth/*` を除く）。JWTはhttpOnlyクッキーに
保存され、リクエストごとに `req.user.id` で検証してから、その user_id に紐づくデータのみを
読み書きします。

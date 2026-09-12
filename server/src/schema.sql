-- AI Drive — MySQL schema
-- メタデータ(ファイル/フォルダ構造・タブ・ユーザー等)を保存するテーブル群。
-- ファイル実体(バイナリ)は R2(S3互換オブジェクトストレージ)に保存し、
-- ここには r2_key（オブジェクトキー）のみを保持する。

CREATE TABLE IF NOT EXISTS users (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  github_id     BIGINT NOT NULL,
  username      VARCHAR(255) NOT NULL,
  display_name  VARCHAR(255) DEFAULT NULL,
  avatar_url    VARCHAR(512) DEFAULT NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_github_id (github_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tabs (
  id          VARCHAR(64) NOT NULL,
  user_id     INT NOT NULL,
  name        VARCHAR(255) NOT NULL,
  icon        VARCHAR(16) NOT NULL DEFAULT '📂',
  sort_order  INT NOT NULL DEFAULT 0,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_tabs_user (user_id),
  CONSTRAINT fk_tabs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 注意: full_path/parent_path は utf8mb4(1文字最大4バイト)でインデックスを張るため、
-- InnoDBのキー長上限(3072バイト)に収まるよう VARCHAR(700) に制限している
-- (700 * 4 = 2800バイト + user_id(4バイト) = 2804バイト、安全マージンあり)。
CREATE TABLE IF NOT EXISTS items (
  id             BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id        INT NOT NULL,
  full_path      VARCHAR(700) NOT NULL,
  name           VARCHAR(255) NOT NULL,
  type           ENUM('file','folder') NOT NULL,
  parent_path    VARCHAR(700) NOT NULL DEFAULT '',
  size           BIGINT NOT NULL DEFAULT 0,
  mime_type      VARCHAR(255) DEFAULT NULL,
  r2_key         VARCHAR(512) DEFAULT NULL,
  original_path  VARCHAR(700) DEFAULT NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_user_path (user_id, full_path),
  KEY idx_user_parent (user_id, parent_path),
  KEY idx_user_name (user_id, name),
  CONSTRAINT fk_items_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS clipboard_items (
  id           VARCHAR(64) NOT NULL,
  user_id      INT NOT NULL,
  op           ENUM('copy','cut') NOT NULL,
  name         VARCHAR(255) NOT NULL,
  type         ENUM('file','folder') NOT NULL,
  source_path  VARCHAR(700) NOT NULL,
  size         BIGINT NOT NULL DEFAULT 0,
  snapshot     JSON NOT NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_clip_user (user_id),
  CONSTRAINT fk_clip_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- undo/redo ログ（直近の操作のみ。永久削除・空にする操作は対象外＝元に戻せない）
CREATE TABLE IF NOT EXISTS undo_log (
  id           BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id      INT NOT NULL,
  kind         ENUM('undo','redo') NOT NULL,
  description  VARCHAR(255) DEFAULT NULL,
  payload      JSON NOT NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_undo_user_kind (user_id, kind, id),
  CONSTRAINT fk_undo_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 前回開いていたタブ・パスを記録（セッション復元用）
CREATE TABLE IF NOT EXISTS user_state (
  user_id        INT NOT NULL,
  active_tab_id  VARCHAR(64) DEFAULT NULL,
  current_path   VARCHAR(700) DEFAULT NULL,
  updated_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id),
  CONSTRAINT fk_state_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

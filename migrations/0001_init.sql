-- D1 initial schema — replaces Firestore collections
-- Run: wrangler d1 execute hightxclient-db --file=migrations/0001_init.sql

CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT,
  display_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user',
  banned INTEGER NOT NULL DEFAULT 0,
  banned_reason TEXT,
  banned_at TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  google_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  ip TEXT,
  user_agent TEXT,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_rt_user ON refresh_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_rt_hash ON refresh_tokens(token_hash);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_prt_user ON password_reset_tokens(user_id);

CREATE TABLE IF NOT EXISTS email_verification_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_evt_user ON email_verification_tokens(user_id);

CREATE TABLE IF NOT EXISTS wallets (
  user_id TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
  balance REAL NOT NULL DEFAULT 0,
  total_top_up REAL NOT NULL DEFAULT 0,
  last_top_up TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS wallet_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  amount REAL NOT NULL,
  balance_before REAL NOT NULL DEFAULT 0,
  balance_after REAL NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  user_email TEXT,
  user_name TEXT,
  ref_id TEXT,
  method TEXT,
  meta TEXT DEFAULT '{}',
  actor_id TEXT,
  actor_name TEXT,
  source TEXT DEFAULT 'server',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wl_user ON wallet_ledger(user_id);
CREATE INDEX IF NOT EXISTS idx_wl_created ON wallet_ledger(created_at DESC);

CREATE TABLE IF NOT EXISTS processed_slips (
  ref_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  amount REAL NOT NULL,
  type TEXT NOT NULL,
  ledger_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS keys (
  id TEXT PRIMARY KEY,
  key_value TEXT NOT NULL,
  product_id TEXT NOT NULL,
  duration_id TEXT NOT NULL,
  product_name TEXT NOT NULL DEFAULT '',
  duration_label TEXT NOT NULL DEFAULT '',
  claimed INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT REFERENCES users(uid),
  claimed_at TEXT,
  batch_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_keys_product ON keys(product_id, duration_id);
CREATE INDEX IF NOT EXISTS idx_keys_claimed ON keys(claimed);
CREATE INDEX IF NOT EXISTS idx_keys_claimed_by ON keys(claimed_by);

CREATE TABLE IF NOT EXISTS archived_keys (
  id TEXT PRIMARY KEY,
  key_value TEXT NOT NULL,
  product_id TEXT NOT NULL,
  duration_id TEXT NOT NULL,
  product_name TEXT NOT NULL DEFAULT '',
  duration_label TEXT NOT NULL DEFAULT '',
  archived_reason TEXT,
  archived_at TEXT NOT NULL DEFAULT (datetime('now')),
  original_batch_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_ak_product ON archived_keys(product_id, duration_id);

CREATE TABLE IF NOT EXISTS key_import_logs (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  duration_id TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  imported_by TEXT REFERENCES users(uid),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS claim_history (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  key_id TEXT,
  key_value TEXT NOT NULL DEFAULT '',
  product_id TEXT NOT NULL,
  duration_id TEXT NOT NULL,
  product_name TEXT NOT NULL DEFAULT '',
  duration_label TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL DEFAULT 0,
  ref_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ch_user ON claim_history(user_id);
CREATE INDEX IF NOT EXISTS idx_ch_product ON claim_history(product_id);
CREATE INDEX IF NOT EXISTS idx_ch_created ON claim_history(created_at DESC);

CREATE TABLE IF NOT EXISTS top_up_history (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  type TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL DEFAULT 0,
  credit_amount REAL NOT NULL DEFAULT 0,
  ref_id TEXT,
  ledger_id TEXT,
  meta TEXT DEFAULT '{}',
  source TEXT DEFAULT 'client',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tuh_user ON top_up_history(user_id);
CREATE INDEX IF NOT EXISTS idx_tuh_ref ON top_up_history(ref_id);
CREATE INDEX IF NOT EXISTS idx_tuh_created ON top_up_history(created_at DESC);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  amount REAL NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  ref_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wt_user ON wallet_transactions(user_id);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'info',
  enabled INTEGER NOT NULL DEFAULT 1,
  order_num INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(uid),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ann_enabled ON announcements(enabled, order_num);

CREATE TABLE IF NOT EXISTS activity_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  details TEXT,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_al_user ON activity_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_al_created ON activity_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS site_settings (
  id TEXT PRIMARY KEY DEFAULT 'site',
  data TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT
);
INSERT OR IGNORE INTO site_settings (id, data) VALUES ('site', '{}');

CREATE TABLE IF NOT EXISTS site_settings_private (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO site_settings_private (id, data) VALUES ('webhooks', '{}');
INSERT OR IGNORE INTO site_settings_private (id, data) VALUES ('commerce', '{}');

CREATE TABLE IF NOT EXISTS secure_config (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO secure_config (id, data) VALUES ('topupProviders', '{}');

CREATE TABLE IF NOT EXISTS wheels (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS wheel_spins (
  id TEXT PRIMARY KEY,
  wheel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  prize_id TEXT,
  prize_label TEXT NOT NULL DEFAULT '',
  reward_type TEXT NOT NULL DEFAULT 'none',
  credit_amount REAL NOT NULL DEFAULT 0,
  product_id TEXT,
  cost REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ws_user ON wheel_spins(user_id);
CREATE INDEX IF NOT EXISTS idx_ws_wheel ON wheel_spins(wheel_id);

CREATE TABLE IF NOT EXISTS wheel_claims (
  id TEXT PRIMARY KEY,
  wheel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  spin_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  prize_label TEXT NOT NULL DEFAULT '',
  product_id TEXT,
  key_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  fulfilled_at TEXT,
  fulfilled_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_wc_user ON wheel_claims(user_id);

CREATE TABLE IF NOT EXISTS booster_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  service TEXT NOT NULL DEFAULT '',
  charge REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  start_count INTEGER,
  remains INTEGER,
  last_checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_bo_user ON booster_orders(user_id);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
  comment TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rev_product ON reviews(product_id);
CREATE INDEX IF NOT EXISTS idx_rev_user ON reviews(user_id);

CREATE TABLE IF NOT EXISTS link_pages (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  published INTEGER NOT NULL DEFAULT 0,
  total_clicks INTEGER NOT NULL DEFAULT 0,
  click_counts TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_lp_owner ON link_pages(owner_id);
CREATE INDEX IF NOT EXISTS idx_lp_slug ON link_pages(slug);

CREATE TABLE IF NOT EXISTS link_clicks (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL,
  link_id TEXT,
  user_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_lc_page ON link_clicks(page_id);

CREATE TABLE IF NOT EXISTS ip_geo_cache (
  ip TEXT PRIMARY KEY,
  data TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS referral_rewards (
  id TEXT PRIMARY KEY,
  referrer_id TEXT NOT NULL,
  referee_id TEXT NOT NULL,
  amount REAL NOT NULL DEFAULT 0,
  type TEXT NOT NULL DEFAULT 'credit',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rr_referrer ON referral_rewards(referrer_id);
CREATE INDEX IF NOT EXISTS idx_rr_referee ON referral_rewards(referee_id);

CREATE TABLE IF NOT EXISTS consent_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  consent_type TEXT NOT NULL DEFAULT 'tos',
  accepted INTEGER NOT NULL DEFAULT 1,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cl_user ON consent_logs(user_id);

CREATE TABLE IF NOT EXISTS slip_verify_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  ref_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  amount REAL NOT NULL DEFAULT 0,
  meta TEXT DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_svl_user ON slip_verify_logs(user_id);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_id TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  window_start TEXT,
  blocked_until TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS otp_codes (
  user_id TEXT PRIMARY KEY REFERENCES users(uid) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS stats (
  id TEXT PRIMARY KEY DEFAULT 'global',
  data TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO stats (id, data) VALUES ('global', '{}');
INSERT OR IGNORE INTO stats (id, data) VALUES ('keyCounts', '{}');

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'info',
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id);
CREATE INDEX IF NOT EXISTS idx_notif_read ON notifications(user_id, read);

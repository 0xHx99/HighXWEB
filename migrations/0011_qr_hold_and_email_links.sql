-- 0011: QR 15-minute hold window, email sign-in links, daily-summary indexes.

-- 1. QR top-up sessions: the cron sweep finds pending sessions past their
--    window (status, expires_at); create reuses a customer's open session.
CREATE INDEX IF NOT EXISTS idx_qr_sessions_status_exp ON qr_top_up_sessions (status, expires_at);
CREATE INDEX IF NOT EXISTS idx_qr_sessions_user_open ON qr_top_up_sessions (user_id, provider, status, expires_at);

-- 2. Passwordless sign-in links (auth action send-email-link / email-link-login).
CREATE TABLE IF NOT EXISTS email_login_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_elt_user ON email_login_tokens(user_id, created_at);

-- Resend cooldowns look up a user's newest token.
CREATE INDEX IF NOT EXISTS idx_prt_user_created ON password_reset_tokens(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_evt_user_created ON email_verification_tokens(user_id, created_at);

-- 3. Daily summary: "keys claimed today" was a scan of every claimed key
--    (only idx_keys_claimed on `claimed`); this makes it a range read.
CREATE INDEX IF NOT EXISTS idx_keys_claimed_at ON keys(claimed, claimed_at);

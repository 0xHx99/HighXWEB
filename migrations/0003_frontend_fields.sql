-- Columns and tables the frontend relied on in Firestore that 0001 didn't carry over.

-- Announcements: image, pinning, author display name
ALTER TABLE announcements ADD COLUMN image_url TEXT;
ALTER TABLE announcements ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE announcements ADD COLUMN created_by_name TEXT NOT NULL DEFAULT '';

-- Client-side attempt diagnostics (claimAttempts / wheelAttempts / topUpAttempts)
CREATE TABLE IF NOT EXISTS attempt_logs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  user_id TEXT NOT NULL,
  attempt_id TEXT,
  status TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_attempt_logs_kind ON attempt_logs (kind, created_at);
CREATE INDEX IF NOT EXISTS idx_attempt_logs_attempt ON attempt_logs (attempt_id);

-- Users: referral + consent tracking (previously ad-hoc Firestore fields)
ALTER TABLE users ADD COLUMN referred_by TEXT;
ALTER TABLE users ADD COLUMN accepted_terms_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN accepted_privacy_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN accepted_at TEXT;
CREATE INDEX IF NOT EXISTS idx_users_referred_by ON users (referred_by);

-- Notifications: optional deep link
ALTER TABLE notifications ADD COLUMN link TEXT;

-- Columns already written by server/claim-keys.ts but missing from 0001
ALTER TABLE claim_history ADD COLUMN user_email TEXT;
ALTER TABLE claim_history ADD COLUMN user_name TEXT;
ALTER TABLE claim_history ADD COLUMN purchase_type TEXT;
ALTER TABLE claim_history ADD COLUMN batch_id TEXT;
ALTER TABLE claim_history ADD COLUMN status TEXT;
ALTER TABLE claim_history ADD COLUMN claim_message TEXT;
ALTER TABLE claim_history ADD COLUMN claim_note TEXT;
ALTER TABLE claim_history ADD COLUMN source TEXT;
ALTER TABLE claim_history ADD COLUMN claimed_at TEXT;

ALTER TABLE wallet_transactions ADD COLUMN user_email TEXT;
ALTER TABLE wallet_transactions ADD COLUMN user_name TEXT;
ALTER TABLE wallet_transactions ADD COLUMN batch_id TEXT;
ALTER TABLE wallet_transactions ADD COLUMN source TEXT;
ALTER TABLE wallet_transactions ADD COLUMN method TEXT;
ALTER TABLE wallet_transactions ADD COLUMN actor_id TEXT;
ALTER TABLE wallet_transactions ADD COLUMN actor_name TEXT;
CREATE INDEX IF NOT EXISTS idx_wallet_tx_user_type ON wallet_transactions (user_id, type);

-- Columns already written by server/spin-wheel.ts but missing from 0001
ALTER TABLE wheels ADD COLUMN prize_stocks TEXT;
ALTER TABLE wheel_claims ADD COLUMN wheel_name TEXT;
ALTER TABLE wheel_claims ADD COLUMN prize_id TEXT;
ALTER TABLE wheel_claims ADD COLUMN product_name TEXT;
ALTER TABLE wheel_claims ADD COLUMN duration_id TEXT;
ALTER TABLE wheel_claims ADD COLUMN duration_label TEXT;
ALTER TABLE wheel_claims ADD COLUMN key_value TEXT;
ALTER TABLE wheel_claims ADD COLUMN user_email TEXT;
ALTER TABLE wheel_claims ADD COLUMN user_name TEXT;
ALTER TABLE wheel_claims ADD COLUMN cost_credit REAL;
ALTER TABLE wheel_claims ADD COLUMN claimed_at TEXT;
ALTER TABLE wheel_spins ADD COLUMN wheel_name TEXT;
ALTER TABLE wheel_spins ADD COLUMN user_email TEXT;
ALTER TABLE wheel_spins ADD COLUMN user_name TEXT;
ALTER TABLE wheel_spins ADD COLUMN product_name TEXT;
ALTER TABLE wheel_spins ADD COLUMN product_days INTEGER;
ALTER TABLE wheel_spins ADD COLUMN product_key TEXT;
ALTER TABLE wheel_spins ADD COLUMN custom_note TEXT;
ALTER TABLE wheel_spins ADD COLUMN at TEXT;

-- Top-up history: method/user/error columns (recordTopUpAttempt + admin credit)
ALTER TABLE top_up_history ADD COLUMN method TEXT;
ALTER TABLE top_up_history ADD COLUMN user_email TEXT;
ALTER TABLE top_up_history ADD COLUMN user_name TEXT;
ALTER TABLE top_up_history ADD COLUMN error TEXT;
ALTER TABLE top_up_history ADD COLUMN attempt_id TEXT;
ALTER TABLE top_up_history ADD COLUMN admin_note TEXT;
ALTER TABLE top_up_history ADD COLUMN admin_by TEXT;

-- Columns already written by server/claim-keys.ts and spin-wheel.ts on keys
ALTER TABLE keys ADD COLUMN claimed_by_email TEXT;
ALTER TABLE keys ADD COLUMN claimed_by_name TEXT;
ALTER TABLE keys ADD COLUMN claim_message TEXT;
ALTER TABLE keys ADD COLUMN claim_note TEXT;
ALTER TABLE keys ADD COLUMN price REAL;
ALTER TABLE keys ADD COLUMN purchase_type TEXT;
ALTER TABLE keys ADD COLUMN wheel_id TEXT;
ALTER TABLE keys ADD COLUMN wheel_prize_id TEXT;
CREATE INDEX IF NOT EXISTS idx_keys_batch ON keys (batch_id);
CREATE INDEX IF NOT EXISTS idx_keys_value ON keys (key_value);

-- Archived keys keep who/when claimed
ALTER TABLE archived_keys ADD COLUMN claimed_by TEXT;
ALTER TABLE archived_keys ADD COLUMN claimed_by_email TEXT;
ALTER TABLE archived_keys ADD COLUMN claimed_by_name TEXT;
ALTER TABLE archived_keys ADD COLUMN claimed_at TEXT;
ALTER TABLE archived_keys ADD COLUMN claim_note TEXT;
ALTER TABLE archived_keys ADD COLUMN price REAL;
ALTER TABLE archived_keys ADD COLUMN purchase_type TEXT;

-- Key import logs: who imported (email) and how
ALTER TABLE key_import_logs ADD COLUMN imported_by_email TEXT;
ALTER TABLE key_import_logs ADD COLUMN source TEXT;

-- Daily Thunder slip-API quota snapshots (dashboard chart)
CREATE TABLE IF NOT EXISTS thunder_usage (
  date TEXT PRIMARY KEY,
  used INTEGER NOT NULL DEFAULT 0,
  remaining INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Manual review of top-ups whose voucher was redeemed but credit failed
ALTER TABLE top_up_history ADD COLUMN review_status TEXT;
ALTER TABLE top_up_history ADD COLUMN reviewed_by TEXT;
ALTER TABLE top_up_history ADD COLUMN reviewed_by_name TEXT;
ALTER TABLE top_up_history ADD COLUMN reviewed_at TEXT;
ALTER TABLE top_up_history ADD COLUMN reject_reason TEXT;
CREATE INDEX IF NOT EXISTS idx_topup_status ON top_up_history (status, created_at);

-- Activity logs: who/where (written by log-activity)
ALTER TABLE activity_logs ADD COLUMN user_email TEXT;
ALTER TABLE activity_logs ADD COLUMN user_name TEXT;
ALTER TABLE activity_logs ADD COLUMN user_agent TEXT;
CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs (created_at);

-- Reviews: reviewer display name snapshot
ALTER TABLE reviews ADD COLUMN user_name TEXT;
CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews (product_id, created_at);

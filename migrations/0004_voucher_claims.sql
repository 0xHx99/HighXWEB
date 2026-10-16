-- One row per TrueMoney voucher, written BEFORE the redeem call so a redeem
-- whose credit never landed (client disconnect, D1 error, lost response) can
-- be recognised and recovered instead of failing as "ซองนี้ถูกใช้หมดแล้ว".
--   pending   — redeem in flight
--   uncertain — TrueMoney reply unreadable; same user may retry and recover
--   rejected  — TrueMoney refused / already used elsewhere; anyone may retry
--   credited  — wallet credited (processed_slips is the source of truth)
--   review    — redeemed but not credited; waiting for an admin
CREATE TABLE IF NOT EXISTS voucher_claims (
  voucher_code TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  amount REAL,
  ledger_id TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

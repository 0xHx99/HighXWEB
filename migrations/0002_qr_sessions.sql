-- QR top-up sessions for PlernPay / RDCW / PromptPay flows
CREATE TABLE IF NOT EXISTS qr_top_up_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  amount REAL NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  qr_payload TEXT,
  provider_ref TEXT,
  credited INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  paid_at TEXT,
  credited_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_qr_sessions_user ON qr_top_up_sessions (user_id);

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

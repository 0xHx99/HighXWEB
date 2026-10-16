-- Admin audit trail: staff actions (ban/unban, credit adjustments, key imports,
-- edits and deletes) are now written by the server into activity_logs with the
-- object they acted on in `target` (a user email, product/duration, key id…),
-- so the Audit Log viewer can filter by admin, action, target and time.

ALTER TABLE activity_logs ADD COLUMN target TEXT;
CREATE INDEX IF NOT EXISTS idx_al_action ON activity_logs(action, created_at DESC);

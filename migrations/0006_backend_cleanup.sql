-- Backend cleanup after the link tree remaster (0005) and the API audit.
--
-- 1. Sunset the pre-0005 link tables. 0005 copied every link_pages row into
--    link_profiles/link_items; since then nothing reads or writes either table
--    (the legacy /api/db link-page actions and the link_clicks log were removed).
--    Old JSON backups that contain link pages still restore: owner-backup-import
--    converts them straight into the new tables. Before applying in production,
--    note the D1 bookmark (`wrangler d1 time-travel info hightxclient-db`) so
--    the drop can be undone with Time Travel if ever needed.
DROP TABLE IF EXISTS link_clicks;
DROP TABLE IF EXISTS link_pages;

-- 2. Missing indexes on lookups the API runs on every request of that kind.
--    Password-reset / email-verify links look tokens up by hash.
CREATE INDEX IF NOT EXISTS idx_prt_hash ON password_reset_tokens(token_hash);
CREATE INDEX IF NOT EXISTS idx_evt_hash ON email_verification_tokens(token_hash);
--    Attempt lookup / reconcile search the ledger by provider reference.
CREATE INDEX IF NOT EXISTS idx_wl_ref ON wallet_ledger(ref_id);
--    Admin wallet-transaction list (ORDER BY created_at DESC) and owner date-range resets.
CREATE INDEX IF NOT EXISTS idx_wt_created ON wallet_transactions(created_at DESC);
--    Spin-wheel cooldown: WHERE wheel_id = ? AND user_id = ? ORDER BY at DESC LIMIT 1.
CREATE INDEX IF NOT EXISTS idx_ws_wheel_user_at ON wheel_spins(wheel_id, user_id, at);

-- 3. Redundant indexes — each is a prefix/duplicate of another index, so they
--    only cost write time and storage.
DROP INDEX IF EXISTS idx_activity_logs_created; -- duplicate of idx_al_created (created_at DESC)
DROP INDEX IF EXISTS idx_rev_product;           -- prefix of idx_reviews_product (product_id, created_at)
DROP INDEX IF EXISTS idx_notif_user;            -- prefix of idx_notif_read (user_id, read)
DROP INDEX IF EXISTS idx_wt_user;               -- prefix of idx_wallet_tx_user_type (user_id, type)

-- Already covered (verified in this audit, no change needed):
--   users: PK uid, idx_users_email, idx_users_google_id, idx_users_referred_by
--   voucher_claims: PK voucher_code (the only lookup key)
--   link_profiles: UNIQUE slug, idx_lprof_owner · link_items: idx_litem_profile
--   link_profile_stats: PK (profile_id, day) serves the per-page date range
--   keys: idx_keys_product, idx_keys_claimed, idx_keys_claimed_by, idx_keys_batch, idx_keys_value
-- There are no `products` or `orders` tables: products live in site_settings
-- JSON; purchases are keys + claim_history + wallet_transactions (indexed above).

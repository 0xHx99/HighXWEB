-- Promotions audit.
--
-- 1. Coupon and gift-code usage was a counter inside the settings JSON
--    (usedCount / usedBy), bumped after the purchase / credit had committed:
--    concurrent redemptions overwrote each other's bump, a coupon that made the
--    order free was never counted, and every admin "Save" wrote back the
--    counts the admin page had loaded (resetting them). Each redemption is now
--    a row here, inserted in the same D1 batch as the purchase / credit by an
--    INSERT … SELECT … WHERE (uses so far) < limit, followed by a
--    checkout_guards row that aborts the batch when the limit was hit.
--    Effective usage = the legacy JSON counter (frozen) + rows here.
CREATE TABLE IF NOT EXISTS promo_redemptions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,              -- 'coupon' | 'giftcode'
  promo_id TEXT NOT NULL,
  code TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_email TEXT,
  order_id TEXT,                   -- coupon: checkout order id · gift code: ledger id
  amount REAL NOT NULL DEFAULT 0,  -- coupon: discount given · gift code: credit added
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pr_promo ON promo_redemptions(kind, promo_id, user_id);
CREATE INDEX IF NOT EXISTS idx_pr_created ON promo_redemptions(created_at DESC);

-- 2. The monthly leaderboard is now aggregated live from claim_history
--    (server/leaderboard.ts, idx_ch_created). The cached stats/leaderboard_YYYY-MM
--    blobs were corrupted by the old per-purchase increment (it wrote numbers
--    over {name, spent, items} objects) and are no longer read.
DELETE FROM stats WHERE id LIKE 'leaderboard_%';

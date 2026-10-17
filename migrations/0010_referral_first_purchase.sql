-- Referral rewards are paid on the referred friend's first paid purchase, not
-- at sign-up (sign-up payouts could be farmed with throwaway accounts).
--
-- apply-referral now records one referral_rewards row per referral
-- (type 'referral', status 'pending'). Checkout flips it to 'paid' inside the
-- purchase transaction — only while it is still pending and the buyer has no
-- earlier purchase — and credits the referrer (and the friend's bonus) in the
-- same batch, conditioned on that flip, so a reward is paid exactly once.
--
-- Rows written by the old flow were paid at sign-up ('credit') or never paid
-- ('discount_percent', a reward type that has been removed): they become
-- 'paid' and 'void' so checkout never pays them again.
ALTER TABLE referral_rewards ADD COLUMN status TEXT NOT NULL DEFAULT 'paid';
ALTER TABLE referral_rewards ADD COLUMN order_id TEXT;
ALTER TABLE referral_rewards ADD COLUMN paid_at TEXT;
ALTER TABLE referral_rewards ADD COLUMN referee_amount REAL NOT NULL DEFAULT 0;
UPDATE referral_rewards SET status = 'void' WHERE type = 'discount_percent';
CREATE INDEX IF NOT EXISTS idx_rr_referee_status ON referral_rewards(referee_id, status);
CREATE INDEX IF NOT EXISTS idx_rr_referrer_status ON referral_rewards(referrer_id, status);

-- Atomic checkout (server/claim-keys.ts).
--
-- A D1 batch runs as one transaction, but an UPDATE that matches no rows is
-- not an error — so "debit wallet + claim keys" could half-succeed (charged
-- without keys when another buyer took them, or keys without a successful
-- debit). Checkout now:
--   1. tags every key it claims with a server-generated order_id, choosing
--      the keys inside the UPDATE itself (no pre-selected ids to race on);
--   2. after the wallet debit and after each key claim, inserts a guard row
--      `ok = (changes() = expected)`; the CHECK makes a shortfall raise an
--      error, which rolls the whole batch back;
--   3. writes claim_history from the keys actually tagged with its order_id.

ALTER TABLE keys ADD COLUMN order_id TEXT;
CREATE INDEX IF NOT EXISTS idx_keys_order ON keys(order_id);

-- Rows exist only inside a checkout batch (deleted by its last statement).
CREATE TABLE IF NOT EXISTS checkout_guards (
  order_id TEXT NOT NULL,
  step TEXT NOT NULL,
  ok INTEGER NOT NULL CHECK (ok = 1)
);

-- Storefront stock is now counted live from `keys` (server/_shared/stock.ts):
-- GROUP BY on the unclaimed rows, served by this index.
CREATE INDEX IF NOT EXISTS idx_keys_unclaimed ON keys(claimed, product_id, duration_id);
-- The old snapshot (`stats/keyCounts`) drifted and is no longer read.
DELETE FROM stats WHERE id = 'keyCounts';

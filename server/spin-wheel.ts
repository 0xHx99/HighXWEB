// Server-side wheel spin.
// - Verifies caller's JWT (HMAC-SHA256)
// - Reads wheel config, user spin state, wallet, and keys from D1
// - Executes spin atomically via D1 batch writes
// - Returns chosen prize + claimed key (if product reward)
//
// Always returns HTTP 200; status in JSON body.

import { verifyLiveCaller, authErrorResponse, corsHeaders } from "./_shared/jwtAuth.ts";
import { getDoc, queryDocs, countDocs, patchDoc, newId } from "./_shared/d1.ts";
import { getBindings } from "./_shared/runtime.ts";
import { purgeStockCache } from "./_shared/stock.ts";

type D1Like = { prepare(s: string): { bind(...v: unknown[]): { run(): Promise<unknown>; first<T>(): Promise<T | null> } }; batch(ss: unknown[]): Promise<unknown[]> };
function db(): D1Like { return (getBindings() as any).DB as D1Like; }

// ─── Per-IP rate limit (10 spins/min) ───
const ipBuckets = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  const arr = (ipBuckets.get(ip) || []).filter((t) => now - t < 60_000);
  if (arr.length >= 10) { ipBuckets.set(ip, arr); return true; }
  arr.push(now);
  ipBuckets.set(ip, arr);
  return false;
}

// ─── Per-uid in-flight lock ───
const inFlight = new Set<string>();

// ─── Weighted random ───
function weightedPick<T>(items: T[], getW: (x: T) => number): T {
  const total = items.reduce((s, x) => s + Math.max(0, getW(x)), 0);
  if (total <= 0) return items[items.length - 1];
  let r = Math.random() * total;
  for (const it of items) {
    r -= Math.max(0, getW(it));
    if (r <= 0) return it;
  }
  return items[items.length - 1];
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const ip =
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    "unknown";

  if (rateLimited(ip)) {
    return new Response(JSON.stringify({ ok: false, error: "rate_limited" }), {
      status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  let uid = "";
  let userEmail = "";

  try {
    const body = await req.json().catch(() => ({}));
    const wheelId: string = body.wheelId;
    if (!wheelId) {
      return new Response(JSON.stringify({ ok: false, error: "missing_args" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 1. Verify caller (token) + ban state (D1) — banned users can't spend or win.
    let auth: { uid: string; email: string; role: string; banned: boolean };
    try {
      auth = await verifyLiveCaller(req);
    } catch (e) {
      return authErrorResponse(e);
    }
    if (auth.banned) {
      return new Response(JSON.stringify({ ok: false, error: "banned" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    uid = auth.uid;
    userEmail = auth.email || "";

    if (inFlight.has(uid)) {
      return new Response(JSON.stringify({ ok: false, error: "spin_in_progress" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    inFlight.add(uid);

    // 2. Read site settings for wheel config
    const settingsRow = await getDoc("site_settings", "site");
    const settings: any = settingsRow?.data || {};
    const wheelCfg = (settings.wheels || []).find((w: any) => w.id === wheelId && w.enabled);
    if (!wheelCfg) {
      return new Response(JSON.stringify({ ok: false, error: "wheel_not_found" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const productCfg: any[] = settings.products || [];

    // 3. Read wheel state (prize stocks), spin history, wallet, user profile in parallel
    const [wheelRow, walletRow, userRow] = await Promise.all([
      getDoc("wheels", wheelId),
      getDoc("wallets", uid),
      getDoc("users", uid),
    ]);

    const [spinCount, lastSpinRows] = await Promise.all([
      countDocs("wheel_spins", [["wheel_id", "=", wheelId], ["user_id", "=", uid]]),
      queryDocs("wheel_spins", [["wheel_id", "=", wheelId], ["user_id", "=", uid]], { orderBy: "at", orderDir: "DESC", limit: 1 }),
    ]);

    const lastSpinAt = lastSpinRows.length > 0 ? new Date(String(lastSpinRows[0].at || 0)).getTime() : 0;

    // ─── Validate cooldown / maxSpins / balance ───
    const cooldownSec = Number(wheelCfg.cooldownSeconds || 0);
    if (cooldownSec > 0 && lastSpinAt + cooldownSec * 1000 > Date.now()) {
      const remain = Math.ceil((lastSpinAt + cooldownSec * 1000 - Date.now()) / 1000);
      return new Response(JSON.stringify({ ok: false, error: "cooldown", remain }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (Number(wheelCfg.maxSpinsPerUser || 0) > 0 && spinCount >= Number(wheelCfg.maxSpinsPerUser)) {
      return new Response(JSON.stringify({ ok: false, error: "max_spins" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const cost = Number(wheelCfg.cost || 0);
    const balance = Number(walletRow?.balance || 0);
    if (cost > 0 && balance < cost) {
      return new Response(JSON.stringify({ ok: false, error: "insufficient" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 4. Build effective prize stocks (wheel doc state overrides config defaults)
    const rawStocks: Record<string, number> = wheelRow?.prize_stocks
      ? (typeof wheelRow.prize_stocks === "object" ? wheelRow.prize_stocks as Record<string, number> : JSON.parse(String(wheelRow.prize_stocks)))
      : {};
    const stocks: Record<string, number> = {};
    for (const p of wheelCfg.prizes || []) {
      stocks[p.id] = rawStocks[p.id] === undefined ? Number(p.stock) : Number(rawStocks[p.id]);
    }

    // 5. Eligible prizes (weight > 0 + has stock)
    const eligible = (wheelCfg.prizes || []).filter((p: any) =>
      Number(p.weight || 0) > 0 && (stocks[p.id] === -1 || (stocks[p.id] ?? 0) > 0)
    );
    if (eligible.length === 0) {
      return new Response(JSON.stringify({ ok: false, error: "all_out_of_stock" }), {
        status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 6. Server-side weighted pick
    const prize: any = weightedPick(eligible, (p: any) => Number(p.weight) || 0);
    const isProductReward = prize.rewardType === "product" && !!prize.productId;
    const productInfo = isProductReward ? productCfg.find((x: any) => x.id === prize.productId) : null;
    const targetDurationId: string =
      prize.productDurationId ||
      (productInfo && prize.productDays
        ? (productInfo.durations || []).find((d: any) => Number(d.days) === Number(prize.productDays))?.id || ""
        : "");

    // 7. If product reward: find unclaimed key
    let claimedKey: { id: string; value: string; durationId: string } | null = null;
    if (isProductReward) {
      const where: [string, "=", unknown][] = [
        ["product_id", "=", prize.productId],
        ["claimed", "=", 0],
      ];
      if (targetDurationId) where.push(["duration_id", "=", targetDurationId]);
      const keyRows = await queryDocs("keys", where, { limit: 1 });
      if (keyRows.length > 0) {
        claimedKey = {
          id: String(keyRows[0].id),
          value: String(keyRows[0].key_value || keyRows[0].key || ""),
          durationId: String(keyRows[0].duration_id || ""),
        };
      }
    }

    // 8. Build D1 batch writes
    const nowIso = new Date().toISOString();
    const spinId = newId();
    const creditWin = prize.rewardType === "credit" ? Number(prize.creditAmount || 0) : 0;
    const netDelta = creditWin - cost;
    const d = db();
    const stmts: unknown[] = [];
    // Guard rows (migration 0007): a short debit or a key someone else took
    // raises a CHECK error, which rolls the whole spin back.
    const guard = (step: string) =>
      d.prepare("INSERT INTO checkout_guards (order_id, step, ok) VALUES (?, ?, changes() = 1)").bind(spinId, step);

    // Deduct cost from wallet
    if (cost > 0) {
      stmts.push(
        d.prepare("UPDATE wallets SET balance = balance - ?, updated_at = ? WHERE user_id = ? AND balance >= ?")
          .bind(cost, nowIso, uid, cost)
      );
      stmts.push(guard("wallet"));
    }
    // Add credit win to wallet
    if (creditWin > 0) {
      stmts.push(
        d.prepare("UPDATE wallets SET balance = balance + ?, updated_at = ? WHERE user_id = ?")
          .bind(creditWin, nowIso, uid)
      );
    }
    // Claim key
    if (claimedKey) {
      stmts.push(
        d.prepare(
          "UPDATE keys SET claimed=1, claimed_by=?, claimed_by_email=?, claimed_at=?, price=0, purchase_type='wheel', claim_note=?, wheel_id=?, wheel_prize_id=? WHERE id=? AND claimed=0"
        ).bind(uid, userEmail, nowIso, `รางวัลจากวงล้อ: ${wheelCfg.name}`, wheelId, prize.id, claimedKey.id)
      );
      stmts.push(guard("key"));
    }
    // Insert spin record
    stmts.push(
      d.prepare(
        `INSERT INTO wheel_spins (id, wheel_id, wheel_name, user_id, user_email, user_name, prize_id, prize_label, reward_type, credit_amount, product_id, product_name, product_days, product_key, custom_note, cost, at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).bind(
        spinId, wheelId, wheelCfg.name,
        uid, userEmail, String(userRow?.display_name || userEmail || ""),
        prize.id, prize.label, prize.rewardType,
        creditWin,
        prize.productId || null, productInfo?.name || null,
        Number(prize.productDays || 0), claimedKey?.value || null,
        prize.customNote || null,
        cost, nowIso
      )
    );
    // Insert claim record if product reward
    if (claimedKey) {
      const durLabel = (productInfo?.durations || []).find((d: any) => d.id === targetDurationId)?.label || (prize.productDays ? `${prize.productDays} วัน` : "");
      stmts.push(
        d.prepare(
          `INSERT INTO wheel_claims (id, wheel_id, wheel_name, prize_id, prize_label, product_id, product_name, duration_id, duration_label, key_value, user_id, user_email, user_name, cost_credit, claimed_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        ).bind(
          newId(), wheelId, wheelCfg.name,
          prize.id, prize.label,
          prize.productId, productInfo?.name || prize.label,
          targetDurationId, durLabel,
          claimedKey.value,
          uid, userEmail, String(userRow?.display_name || userEmail || ""),
          cost, nowIso
        )
      );
    }
    // Wallet ledger entries
    if (cost > 0) {
      stmts.push(
        d.prepare(
          `INSERT INTO wallet_ledger (id, user_id, type, amount, balance_before, balance_after, description, ref_id, method, source, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,'server',?)`
        ).bind(newId(), uid, "wheel_spend", -cost, balance, balance - cost, `หมุนวงล้อ: ${wheelCfg.name}`, spinId, "wheel", nowIso)
      );
    }
    if (creditWin > 0) {
      stmts.push(
        d.prepare(
          `INSERT INTO wallet_ledger (id, user_id, type, amount, balance_before, balance_after, description, ref_id, method, source, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,'server',?)`
        ).bind(newId(), uid, "wheel_prize", creditWin, balance - cost, balance + netDelta, `รางวัลวงล้อ: ${prize.label}`, spinId, "wheel", nowIso)
      );
    }

    stmts.push(d.prepare("DELETE FROM checkout_guards WHERE order_id = ?").bind(spinId));

    // 9. Execute batch (one transaction)
    try {
      await d.batch(stmts);
    } catch (e: any) {
      if (!/CHECK constraint failed/i.test(String(e?.message))) throw e;
      // Rolled back — nothing charged. Balance changed, or the key was taken meanwhile.
      const w = await getDoc("wallets", uid);
      const reason = cost > 0 && Number(w?.balance ?? 0) < cost ? "insufficient" : "all_out_of_stock";
      return new Response(JSON.stringify({ ok: false, error: reason }), {
        status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 10. Update prize stocks after the batch (optimistic, non-atomic)
    const newStocks = { ...stocks };
    if (newStocks[prize.id] !== -1) newStocks[prize.id] = Math.max(0, (newStocks[prize.id] ?? 0) - 1);
    await patchDoc("wheels", wheelId, { prize_stocks: JSON.stringify(newStocks), updated_at: nowIso }).catch((e: any) => {
      console.warn("[spin-wheel] prize_stocks update failed:", e?.message);
    });

    // Stock is counted live from keys; just drop the cached storefront counts.
    if (isProductReward && claimedKey) await purgeStockCache();

    return new Response(JSON.stringify({
      ok: true,
      prize: {
        id: prize.id,
        label: prize.label,
        rewardType: prize.rewardType,
        creditAmount: creditWin,
        productId: prize.productId || null,
        productName: productInfo?.name || null,
        productDays: Number(prize.productDays || 0),
        durationId: targetDurationId,
        customNote: prize.customNote || null,
      },
      claimedKey: claimedKey?.value || null,
      newBalance: balance + netDelta,
      newSpinCount: spinCount + 1,
    }), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (e: any) {
    console.error("[spin-wheel] error:", e);
    return new Response(JSON.stringify({ ok: false, error: "server_error" }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } finally {
    if (uid) inFlight.delete(uid);
  }
}

// Server-authoritative checkout.
//
// The browser sends only WHAT it wants (product/duration/qty, coupon code,
// whether to pay with credit). Everything that decides money — role, prices,
// discounts, coupon validity, wallet balance, stock — is read from Firestore
// here, and the debit + key allocation + history are committed in ONE
// Firestore transaction. Either the customer pays and gets every key, or
// nothing changes.
//
// Body: { items: [{productId, durationId, quantity}], batchId, claimMessage?,
//         couponCode?, useCredits?, quoteOnly? }
// Auth: Authorization: Bearer <Firebase ID token>
// Pattern: always HTTP 200, JSON body with success flag.

import { corsHeaders, verifyFirebaseRequest, authErrorResponse, AuthError } from "./_shared/firebaseAuth.ts";
import { firestore, setDoc, patchDoc, newId } from "./_shared/firestoreRest.ts";
import { quoteCheckout, FREE_CLAIM_ROLES, type CartItemInput } from "./_shared/pricing.ts";
import { stockSoldWrite, incrementWrite, leaderboardDoc, bangkokMonth } from "./_shared/stats.ts";

const ok = (body: unknown) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { ...corsHeaders, "Content-Type": "application/json" },
});

// ── In-memory server-side rate limit (per uid + per ip) ──
const uidRl = new Map<string, { c: number; ts: number }>();
const ipRl = new Map<string, { c: number; ts: number }>();
function bump(map: Map<string, { c: number; ts: number }>, key: string, windowMs: number, max: number): boolean {
  const now = Date.now();
  const rec = map.get(key);
  if (!rec || now - rec.ts > windowMs) { map.set(key, { c: 1, ts: now }); return false; }
  rec.c++;
  return rec.c > max;
}

const tsMs = (v: unknown): number => {
  if (!v) return 0;
  if (typeof v === "string") return new Date(v).getTime() || 0;
  if (typeof v === "object" && v && "seconds" in (v as any)) return Number((v as any).seconds) * 1000;
  return 0;
};

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const auth = await verifyFirebaseRequest(req);
    const uid = auth.uid;
    const email = auth.email || "";

    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    if (bump(uidRl, uid, 60_000, 10)) return ok({ success: false, error: "ใช้งานบ่อยเกินไป กรุณารอสักครู่" });
    if (bump(ipRl, ip, 60_000, 30)) return ok({ success: false, error: "IP ใช้งานบ่อยเกินไป กรุณารอสักครู่" });

    const body = await req.json().catch(() => ({}));
    const items: CartItemInput[] = Array.isArray(body?.items) ? body.items : [];
    const batchId = String(body?.batchId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);
    const claimMessage = String(body?.claimMessage || "").slice(0, 1000);
    const couponCode = String(body?.couponCode || "").slice(0, 64);
    const useCredits = Boolean(body?.useCredits);
    const quoteOnly = Boolean(body?.quoteOnly);
    if (!items.length || (!batchId && !quoteOnly)) return ok({ success: false, error: "missing items or batchId" });

    const fs = await firestore();

    // ── Pre-transaction reads (validation that doesn't need locks) ──
    const [userDoc, settingsDoc, privDoc] = await fs.batchGet([`users/${uid}`, "settings/site", "siteSettingsPrivate/commerce"]);
    const profile = userDoc.data;
    if (profile.banned) return ok({ success: false, error: "บัญชีถูกระงับ" });
    const role = String(profile.role || "user").toLowerCase().trim();
    // Coupons moved to the admin-only private doc; fall back to the legacy public field.
    const couponPath = Array.isArray(privDoc.data.coupons) ? "siteSettingsPrivate/commerce" : "settings/site";
    const settings: Record<string, any> = { ...settingsDoc.data, coupons: (couponPath === "settings/site" ? settingsDoc.data : privDoc.data).coupons || [] };

    let totalSpend = 0;
    if (settings.vipTiers?.enabled) {
      const spends = await fs.query("walletTransactions", [["userId", "EQUAL", uid], ["type", "EQUAL", "purchase"]]);
      totalSpend = spends.reduce((s, d) => s + (Number(d.data.amount) || 0), 0);
    }

    const quote = quoteCheckout({ settings, role, uid, totalSpend, useCredits, items, couponCode });
    if (!quote.ok) return ok({ success: false, error: quote.error });
    const totalQty = quote.lines.reduce((s, l) => s + l.quantity, 0);
    if (totalQty > 200) return ok({ success: false, error: "invalid quantity" });
    if (quoteOnly) return ok({ success: true, quote });

    if (quote.free && !claimMessage.trim()) return ok({ success: false, error: "กรุณาพิมพ์ข้อความก่อนกดรับฟรี" });

    // Per-user lifetime limit + cooldown (staff are exempt from cooldown, as before).
    // Runs inside each transaction attempt, AFTER the per-user checkout lock is
    // read: two simultaneous checkouts by one user then conflict on that lock,
    // one is retried, and the retry sees the other's keys. (Checked before the
    // transaction, parallel requests could each pass and exceed the limit.)
    const isStaff = FREE_CLAIM_ROLES.includes(role);
    const limitError = async (): Promise<string | null> => {
      for (const l of quote.lines) {
        if (l.maxPerUser > 0) {
          const owned = await fs.count("keys", [["claimedBy", "EQUAL", uid], ["productId", "EQUAL", l.productId], ["durationId", "EQUAL", l.durationId]]);
          if (owned + l.quantity > l.maxPerUser) {
            return `${l.productName} (${l.durationLabel}) จำกัด ${l.maxPerUser} คีย์ต่อคน (มีแล้ว ${owned})`;
          }
        }
        if (!isStaff && settings.cooldownEnabled !== false) {
          const product = (settings.products || []).find((p: any) => p?.id === l.productId);
          const dur = (product?.durations || []).find((d: any) => d?.id === l.durationId) || {};
          const cdHours = dur.cooldownEnabled !== false && dur.cooldownHours > 0 ? dur.cooldownHours : (settings.claimCooldownHours || 0);
          if (cdHours > 0) {
            const hist = await fs.query("claimHistory", [["userId", "EQUAL", uid], ["productId", "EQUAL", l.productId], ["durationId", "EQUAL", l.durationId]], { select: ["claimedAt", "createdAt"] });
            const last = Math.max(0, ...hist.map((h) => tsMs(h.data.claimedAt) || tsMs(h.data.createdAt)));
            const waitMs = last + cdHours * 3_600_000 - Date.now();
            if (last && waitMs > 0) {
              const mins = Math.ceil(waitMs / 60000);
              return `⏳ ${l.productName} (${l.durationLabel}) ต้องรออีก ${mins < 60 ? `${mins} นาที` : `${Math.floor(mins / 60)} ชม. ${mins % 60} นาที`}`;
            }
          }
        }
      }
      return null;
    };

    const displayName = String(profile.displayName || email || "");
    const lockPath = `checkoutLocks/${uid}`;

    // ── Transaction: lock checkout + wallet + settings (coupon counter) + keys, then commit ──
    for (let attempt = 1; attempt <= 3; attempt++) {
      const txn = await fs.begin();
      try {
        const [wallet, liveCoupons] = await fs.batchGet([`wallets/${uid}`, couponPath, lockPath], txn);
        const limitErr = await limitError();
        if (limitErr) {
          await fs.rollback(txn);
          return ok({ success: false, error: limitErr });
        }
        const balance = Number(wallet.data.balance || 0);
        const charge = quote.free ? 0 : quote.total;
        if (charge > 0 && balance < charge) {
          await fs.rollback(txn);
          return ok({ success: false, error: `ยอดเงินไม่เพียงพอ (ต้องการ ฿${charge.toLocaleString()} มีอยู่ ฿${balance.toLocaleString()})`, code: "INSUFFICIENT_FUNDS" });
        }

        const writes: unknown[] = [];
        const groups: Array<{ productId: string; durationId: string; productName: string; durationLabel: string; keys: string[]; claimedIds: string[]; unitPrice: number }> = [];

        for (const l of quote.lines) {
          const free = await fs.query("keys", [
            ["productId", "EQUAL", l.productId],
            ["durationId", "EQUAL", l.durationId],
            ["claimed", "EQUAL", false],
          ], { limit: l.quantity, transaction: txn });
          if (free.length < l.quantity) {
            await fs.rollback(txn);
            return ok({ success: false, error: `คีย์ ${l.productName} (${l.durationLabel}) ${free.length === 0 ? "หมดแล้ว" : `เหลือเพียง ${free.length}`} — ยังไม่ได้หักเงิน`, code: "OUT_OF_STOCK" });
          }
          const g = { productId: l.productId, durationId: l.durationId, productName: l.productName, durationLabel: l.durationLabel, keys: [] as string[], claimedIds: [] as string[], unitPrice: l.unitPrice };
          for (const k of free) {
            const keyStr = String(k.data.key || "");
            const keyId = k.path.split("/").pop()!;
            g.keys.push(keyStr);
            g.claimedIds.push(keyId);
            writes.push(patchDoc(k.path, {
              claimed: true, claimedBy: uid, claimedByEmail: email, claimedByName: displayName,
              batchId, claimMessage, claimNote: l.claimNote, price: l.unitPrice, purchaseType: quote.purchaseType,
            }, ["claimedAt"]));
            writes.push(setDoc(`claimHistory/${newId()}`, {
              userId: uid, userEmail: email, userName: displayName,
              productId: l.productId, productName: l.productName,
              durationId: l.durationId, durationLabel: l.durationLabel,
              key: keyStr, keyId, price: l.unitPrice, purchaseType: quote.purchaseType,
              batchId, status: "success", claimMessage, claimNote: l.claimNote, source: "server",
            }, ["claimedAt", "createdAt"]));
          }
          groups.push(g);
          // Storefront stock counter (read by get-key-counts instead of scanning keys).
          writes.push(stockSoldWrite(l.productId, l.durationId, free.length));
        }
        // Touching the lock doc makes concurrent checkouts by this user conflict.
        writes.push(setDoc(lockPath, { userId: uid, batchId }, ["updatedAt"]));
        // Monthly spend leaderboard (free claims don't count, as before).
        if (quote.purchaseType !== "free") {
          const spent = quote.lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
          const items = quote.lines.reduce((s, l) => s + l.quantity, 0);
          const name = displayName.includes("@") ? displayName.split("@")[0] : displayName;
          writes.push(incrementWrite(leaderboardDoc(bangkokMonth()), [
            [["users", uid, "spent"], spent],
            [["users", uid, "items"], items],
          ], [[["users", uid, "name"], name || "Unknown"]]));
        }

        let balanceAfter = balance;
        if (charge > 0) {
          balanceAfter = balance - charge;
          const description = `ซื้อสินค้า: ${groups.map((g) => `${g.productName} (${g.durationLabel}) x${g.keys.length}`).join(", ")}`;
          writes.push(wallet.exists
            ? patchDoc(`wallets/${uid}`, { balance: balanceAfter, totalSpent: Number(wallet.data.totalSpent || 0) + charge }, ["updatedAt"])
            : setDoc(`wallets/${uid}`, { balance: balanceAfter, userId: uid, totalSpent: charge }, ["createdAt", "updatedAt"]));
          writes.push(setDoc(`walletLedger/${newId()}`, {
            type: "purchase", amount: -charge, description, userId: uid, userEmail: email, userName: displayName,
            refId: batchId, method: "wallet", balanceBefore: balance, balanceAfter,
            meta: { couponId: quote.coupon?.id || null, subtotal: quote.subtotal, bundleDiscount: quote.bundleDiscount, couponDiscount: quote.coupon?.discount || 0 },
            source: "server",
          }, ["createdAt"]));
          writes.push(setDoc(`walletTransactions/${newId()}`, {
            userId: uid, userEmail: email, userName: displayName, amount: charge, description, type: "purchase", batchId, source: "server",
          }, ["createdAt"]));

          if (quote.coupon) {
            const coupons: any[] = Array.isArray(liveCoupons.data.coupons) ? liveCoupons.data.coupons : [];
            const updated = coupons.map((c) => c?.id === quote.coupon!.id
              ? { ...c, usedCount: (Number(c.usedCount) || 0) + 1, usedBy: [...(c.usedBy || []), uid] }
              : c);
            writes.push(patchDoc(couponPath, { coupons: updated }));
          }
        }

        await fs.commit(writes, txn);
        return ok({
          success: true,
          groups,
          charged: charge,
          balanceBefore: balance,
          balanceAfter,
          purchaseType: quote.purchaseType,
          quote,
        });
      } catch (e: any) {
        await fs.rollback(txn);
        // ABORTED = contention with another checkout; retry with fresh reads.
        if (attempt < 3 && /ABORTED|409/.test(String(e?.status) + String(e?.message))) continue;
        throw e;
      }
    }
    return ok({ success: false, error: "ระบบไม่ว่าง กรุณาลองใหม่" });
  } catch (e: any) {
    if (e instanceof AuthError) return authErrorResponse(e);
    console.error("claim-keys", e);
    return ok({ success: false, error: "เกิดข้อผิดพลาดในการกดคีย์" });
  }
}

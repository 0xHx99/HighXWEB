// Edge Function: redeem-giftcode
// Validates a gift code, bumps its usedCount, writes the per-user guard AND
// credits the wallet — all in one Firestore transaction. The browser no
// longer touches the wallet.
//
// Gift codes live in siteSettingsPrivate/commerce (admin-only). Older
// deployments kept them in the public settings/site doc; that is still read
// as a fallback until the owner's admin page migrates them.
//
// Body: { code: string }
// Auth: Authorization: Bearer <Firebase ID token>
// Returns: { success, amount?, code?, id?, balanceAfter?, message }

import { verifyFirebaseRequest, corsHeaders, authErrorResponse } from "./_shared/firebaseAuth.ts";
import { firestore, patchDoc } from "./_shared/firestoreRest.ts";
import { buildCreditWrites } from "./_shared/wallet.ts";

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// Rate limit (per uid, 10/min)
const rl = new Map<string, { count: number; resetAt: number }>();
function allowRate(key: string): boolean {
  const now = Date.now();
  const e = rl.get(key);
  if (!e || now > e.resetAt) { rl.set(key, { count: 1, resetAt: now + 60_000 }); return true; }
  return ++e.count <= 10;
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ success: false, message: "Method not allowed" });

  let uid = "", email = "";
  try {
    const auth = await verifyFirebaseRequest(req);
    uid = auth.uid; email = auth.email || "";
  } catch (e) {
    return authErrorResponse(e);
  }
  if (!allowRate(uid)) return json({ success: false, message: "คำขอมากเกินไป กรุณารอสักครู่" });

  let body: { code?: string };
  try { body = await req.json(); } catch { return json({ success: false, message: "Invalid JSON body" }); }
  const rawCode = String(body.code || "").trim().slice(0, 64);
  if (!rawCode) return json({ success: false, message: "กรุณาระบุ Gift Code" });

  try {
    const fs = await firestore();
    const [userDoc] = await fs.batchGet([`users/${uid}`]);
    if (userDoc.data.banned) return json({ success: false, message: "บัญชีถูกระงับ" });
    const userName = String(userDoc.data.displayName || email || "");
    const guardPath = `processedSlips/gift_${rawCode.replace(/[\/#?\[\]*`.]/g, "_")}_${uid}`;

    for (let attempt = 1; attempt <= 3; attempt++) {
      const txn = await fs.begin();
      try {
        const [priv, pub, guard, wallet] = await fs.batchGet(
          ["siteSettingsPrivate/commerce", "settings/site", guardPath, `wallets/${uid}`], txn);
        if (pub.data.topUp?.giftCodeEnabled === false) { await fs.rollback(txn); return json({ success: false, message: "ระบบ Gift Code ปิดอยู่" }); }
        if (guard.exists) { await fs.rollback(txn); return json({ success: false, message: "คุณเคยใช้ Gift Code นี้แล้ว" }); }

        const source = Array.isArray(priv.data.giftCodes) ? priv : pub;
        const giftCodes: any[] = Array.isArray(source.data.giftCodes) ? source.data.giftCodes : [];
        const idx = giftCodes.findIndex((c: any) => c && c.code === rawCode && c.enabled);
        if (idx < 0) { await fs.rollback(txn); return json({ success: false, message: "Gift Code ไม่ถูกต้องหรือถูกปิดใช้งาน" }); }
        const gc = giftCodes[idx];
        const usedCount = Number(gc.usedCount || 0);
        const maxUses = Number(gc.maxUses || 0);
        if (maxUses > 0 && usedCount >= maxUses) { await fs.rollback(txn); return json({ success: false, message: "Gift Code นี้ถูกใช้ครบจำนวนแล้ว" }); }
        if (gc.expiresAt && new Date(gc.expiresAt) < new Date()) { await fs.rollback(txn); return json({ success: false, message: "Gift Code หมดอายุแล้ว" }); }
        const amount = Number(gc.amount || 0);
        if (!amount || amount <= 0) { await fs.rollback(txn); return json({ success: false, message: "จำนวนเงินของ Gift Code ไม่ถูกต้อง" }); }

        const updatedCodes = giftCodes.map((c, i) => i === idx ? { ...c, usedCount: usedCount + 1 } : c);
        const { writes, after } = buildCreditWrites(wallet, guardPath, {
          uid, email, userName, amount,
          type: "topup_giftcode", method: "giftcode",
          refId: `gift_${rawCode}_${uid}`,
          description: `เติมเงินด้วย Gift Code (${rawCode})`,
          meta: { giftCodeId: String(gc.id || ""), code: rawCode },
          history: { giftCodeId: String(gc.id || ""), code: rawCode },
          extraWrites: [patchDoc(source.path, { giftCodes: updatedCodes })],
        });
        await fs.commit(writes, txn);
        return json({ success: true, amount, code: rawCode, id: gc.id || "", balanceAfter: after, message: "OK" });
      } catch (e: any) {
        await fs.rollback(txn);
        const msg = String(e?.status) + String(e?.message);
        if (/ALREADY_EXISTS/.test(msg)) return json({ success: false, message: "คุณเคยใช้ Gift Code นี้แล้ว" });
        if (attempt < 3 && /ABORTED|409/.test(msg)) continue;
        throw e;
      }
    }
    return json({ success: false, message: "ระบบไม่ว่าง กรุณาลองใหม่" });
  } catch (e) {
    console.error("redeem-giftcode", e);
    return json({ success: false, message: "บันทึกข้อมูลไม่สำเร็จ" });
  }
}

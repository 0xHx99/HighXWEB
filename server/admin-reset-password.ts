// Admin password reset — updates the PBKDF2 hash in D1 users table.
// Replaces the old Firebase Identity Toolkit API approach.

import { verifyJwtRequest, getCallerRole, hashPassword, corsHeaders, authErrorResponse } from "./_shared/jwtAuth.ts";
import { getBindings } from "./_shared/runtime.ts";
import { getDoc, patchDoc } from "./_shared/d1.ts";
import { audit } from "./_shared/audit.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  let callerUid: string;
  try {
    const auth = await verifyJwtRequest(req);
    callerUid = auth.uid;
  } catch (e) {
    return authErrorResponse(e);
  }

  try {
    const { uid, newPassword } = await req.json();

    if (!uid || !newPassword) return json({ success: false, error: "Missing uid or newPassword" }, 400);
    if (typeof newPassword !== "string" || newPassword.length < 6) return json({ success: false, error: "Password must be at least 6 characters" }, 400);
    if (typeof uid !== "string" || uid.length > 128 || newPassword.length > 128) return json({ success: false, error: "Invalid input" }, 400);

    const callerRole = await getCallerRole(callerUid);
    if (!["owner", "admin"].includes(callerRole)) {
      return json({ success: false, error: "Insufficient permissions — admin or owner required" }, 403);
    }

    const targetRow = await getDoc("users", uid);
    if (!targetRow) return json({ success: false, error: "User not found" }, 404);
    const targetRole = String(targetRow.role || "user");
    if (["owner", "admin"].includes(targetRole) && callerRole !== "owner") {
      return json({ success: false, error: "Only the owner can reset an admin/owner password" }, 403);
    }

    const passwordHash = await hashPassword(newPassword);
    await patchDoc("users", uid, { password_hash: passwordHash, updated_at: new Date().toISOString() });
    // A reset password should end every existing session of that user.
    await getBindings().DB!.prepare("UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ? AND revoked = 0").bind(uid).run();
    const me = await getDoc("users", callerUid);
    await audit(req, { uid: callerUid, email: me?.email as string | undefined, name: me?.display_name as string | undefined },
      "password_reset", String(targetRow.email || uid), "แอดมินตั้งรหัสผ่านใหม่ให้ผู้ใช้ (ออกจากระบบทุกอุปกรณ์)");
    return json({ success: true });
  } catch (err: unknown) {
    console.error("admin-reset-password error:", err);
    return json({ success: false, code: "INTERNAL_ERROR", error: "internal error" }, 500);
  }
}

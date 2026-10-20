// /api/auth — all auth actions in one endpoint.
// Action is passed as ?action=<name>. All requests are POST.

import {
  AuthError,
  authErrorResponse,
  corsHeaders,
  hashPassword,
  hashToken,
  requireRole,
  signAccessToken,
  signRefreshToken,
  verifyJwtRequest,
  verifyLiveCaller,
  verifyPassword,
} from "./_shared/jwtAuth.ts";
import { cleanLine } from "./_shared/sanitize.ts";
import { audit } from "./_shared/audit.ts";
import { HttpError, errorResponse } from "./_shared/http.ts";
import { authEmail, authLink, mailConfigured, publicOrigin, sendMail, type AuthMailKind } from "./_shared/mailer.ts";
import {
  getDoc,
  insertDoc,
  newId,
  patchDoc,
  queryDocs,
  runTransaction,
  setDoc,
} from "./_shared/d1.ts";

/** Caller with role/ban from D1; banned callers are refused outright. */
async function liveStaff(req: Request) {
  const caller = await verifyLiveCaller(req);
  if (caller.banned) throw new AuthError("account suspended", 403);
  return caller;
}

const VALID_ROLES = ["owner", "admin", "moderator", "reseller", "hightxcrew", "vip", "user"] as const;
type UserRole = typeof VALID_ROLES[number];

const origin = (req: Request) => req.headers.get("origin") || "*";
const authCors = (req: Request) => ({ ...corsHeaders, "Access-Control-Allow-Origin": origin(req), "Access-Control-Allow-Credentials": "true" });

const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...authCors(req), "Content-Type": "application/json" },
  });

const rtCookie = (token: string, maxAge: number) =>
  `rt=${token}; HttpOnly; SameSite=Strict; Secure; Path=/api/auth; Max-Age=${maxAge}`;

const NOW_ISO = () => new Date().toISOString();

// ─── Email tokens (verify / reset / sign-in link) ────────────────────────────
// Raw tokens only ever leave the server inside the email. (They used to be
// returned in the API response, which let anyone reset any account's password.)

const TOKEN_TABLE: Record<AuthMailKind, string> = {
  verify: "email_verification_tokens",
  reset: "password_reset_tokens",
  signin: "email_login_tokens",
};
const TOKEN_TTL_MS: Record<AuthMailKind, number> = { verify: 24 * 3600_000, reset: 3600_000, signin: 15 * 60_000 };
/** One email of each kind per user per minute. */
const EMAIL_COOLDOWN_MS = 60_000;

/** ISO or SQLite "YYYY-MM-DD HH:MM:SS" (UTC) → ms. */
const toMs = (v: unknown) => {
  const s = String(v ?? "");
  return Date.parse(/[zZ]$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`);
};

/** ms until this user may be sent another email of this kind (0 = now). */
async function cooldownLeft(kind: AuthMailKind, uid: string): Promise<number> {
  const [last] = await queryDocs(TOKEN_TABLE[kind], [["user_id", "=", uid]], { orderBy: "created_at", orderDir: "DESC", limit: 1 });
  if (!last) return 0;
  const left = toMs(last.created_at) + EMAIL_COOLDOWN_MS - Date.now();
  return Number.isFinite(left) && left > 0 ? left : 0;
}

async function brandName(): Promise<string> {
  try {
    const row = await getDoc("site_settings", "site");
    const s = typeof row?.data === "string" ? JSON.parse(row.data) : (row?.data as Record<string, unknown>) || {};
    return typeof s.brandName === "string" ? s.brandName : "";
  } catch {
    return "";
  }
}

const mailUnavailable = () => new HttpError(503, "MAIL_UNAVAILABLE", "ระบบส่งอีเมลยังไม่พร้อมใช้งาน กรุณาติดต่อผู้ดูแล");

/** Store a fresh single-use token and email its link. Throws HttpError if the mail can't go out. */
async function sendAuthEmail(req: Request, kind: AuthMailKind, user: Record<string, unknown>): Promise<void> {
  const raw = signRefreshToken();
  await insertDoc(TOKEN_TABLE[kind], {
    id: newId(),
    user_id: String(user.uid),
    token_hash: await hashToken(raw),
    expires_at: new Date(Date.now() + TOKEN_TTL_MS[kind]).toISOString(),
    created_at: NOW_ISO(),
  });
  const [origin, brand] = await Promise.all([publicOrigin(req), brandName()]);
  const result = await sendMail(authEmail(kind, String(user.email), authLink(origin, kind, raw), brand));
  if (!result.ok) {
    throw result.code === "MAIL_NOT_CONFIGURED" ? mailUnavailable() : new HttpError(502, "MAIL_SEND_FAILED", "ส่งอีเมลไม่สำเร็จ กรุณาลองใหม่อีกครั้ง");
  }
}

/** A valid, unused, unexpired token row of this kind, or an AuthError. */
async function consumableToken(kind: AuthMailKind, token: unknown): Promise<Record<string, unknown>> {
  if (!token) throw new AuthError("token required", 400);
  const rows = await queryDocs(TOKEN_TABLE[kind], [["token_hash", "=", await hashToken(String(token))], ["used", "=", 0]]);
  const row = rows[0];
  if (!row) throw new AuthError("invalid or expired link", 400);
  if (toMs(row.expires_at) < Date.now()) throw new AuthError("link expired", 400);
  return row;
}

/** Fail fast (before any lookup, so it reveals nothing about accounts) when mail can't be sent. */
function requireMail() {
  if (!mailConfigured()) {
    console.error("[auth] email action requested but RESEND_API_KEY / MAIL_FROM are not set");
    throw mailUnavailable();
  }
}

async function issueTokens(req: Request, uid: string, email: string, role: string, ip?: string) {
  const accessToken = await signAccessToken(uid, email, role);
  const refreshRaw = signRefreshToken();
  const refreshHash = await hashToken(refreshRaw);
  const exp = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  await insertDoc("refresh_tokens", {
    id: newId(),
    user_id: uid,
    token_hash: refreshHash,
    expires_at: exp,
    ip: ip || "",
    user_agent: req.headers.get("user-agent") || "",
  });
  return { accessToken, refreshRaw };
}

function userPayload(u: Record<string, unknown>) {
  return {
    uid: u.uid,
    email: u.email,
    displayName: u.display_name || u.displayName || "",
    role: u.role,
    banned: !!u.banned,
    emailVerified: !!u.email_verified,
    googleLinked: !!u.google_id,
    hasPassword: !!u.password_hash,
    acceptedTermsVersion: Number(u.accepted_terms_version ?? 0),
    acceptedPrivacyVersion: Number(u.accepted_privacy_version ?? 0),
    referredBy: u.referred_by ?? null,
  };
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: authCors(req) });

  const url = new URL(req.url);
  const action = url.searchParams.get("action") || "";
  const ip = req.headers.get("cf-connecting-ip") || req.headers.get("x-forwarded-for") || "";

  try {
    // ── login ──────────────────────────────────────────────────────────────
    if (action === "login") {
      const { email, password } = await req.json();
      if (!email || !password) throw new AuthError("email and password required", 400);

      const rows = await queryDocs("users", [["email", "=", String(email).toLowerCase()]]);
      const user = rows[0];
      if (!user || !user.password_hash) throw new AuthError("invalid credentials");
      if (!(await verifyPassword(String(password), String(user.password_hash)))) throw new AuthError("invalid credentials");
      if (user.banned) throw new AuthError("account suspended");

      const { accessToken, refreshRaw } = await issueTokens(req, String(user.uid), String(user.email), String(user.role), ip);
      return new Response(JSON.stringify({ success: true, user: userPayload(user), accessToken }), {
        status: 200,
        headers: { ...authCors(req), "Content-Type": "application/json", "Set-Cookie": rtCookie(refreshRaw, 7 * 86400) },
      });
    }

    // ── register ────────────────────────────────────────────────────────────
    if (action === "register") {
      const { email, password, displayName } = await req.json();
      if (!email || !password || !displayName) throw new AuthError("email, password and displayName required", 400);
      if (String(password).length < 6) throw new AuthError("password must be at least 6 characters", 400);

      const existing = await queryDocs("users", [["email", "=", String(email).toLowerCase()]]);
      if (existing.length) throw new AuthError("email already registered", 409);

      const uid = newId();
      const hash = await hashPassword(String(password));
      const now = NOW_ISO();
      await setDoc("users", uid, {
        uid,
        email: String(email).toLowerCase(),
        password_hash: hash,
        display_name: cleanLine(displayName, 100) || String(email).split("@")[0],
        role: "user",
        banned: 0,
        email_verified: 0,
        created_at: now,
        updated_at: now,
      });

      const user = await getDoc("users", uid);
      // The account exists either way; a failed send is reported so the UI can offer "resend".
      let verificationEmailSent = false;
      try {
        await sendAuthEmail(req, "verify", user!);
        verificationEmailSent = true;
      } catch (e) {
        console.error(`[auth] register: verification email failed for uid=${uid}:`, e instanceof Error ? e.message : e);
      }
      const { accessToken, refreshRaw } = await issueTokens(req, uid, String(email).toLowerCase(), "user", ip);
      return new Response(JSON.stringify({ success: true, user: userPayload(user!), accessToken, verificationEmailSent }), {
        status: 200,
        headers: { ...authCors(req), "Content-Type": "application/json", "Set-Cookie": rtCookie(refreshRaw, 7 * 86400) },
      });
    }

    // ── refresh ─────────────────────────────────────────────────────────────
    if (action === "refresh") {
      const cookies = req.headers.get("cookie") || "";
      const rt = cookies.match(/(?:^|;\s*)rt=([^;]+)/)?.[1];
      if (!rt) throw new AuthError("no refresh token");

      const rtHash = await hashToken(rt);
      const rows = await queryDocs("refresh_tokens", [["token_hash", "=", rtHash], ["revoked", "=", 0]]);
      const stored = rows[0];
      if (!stored) throw new AuthError("invalid refresh token");
      if (new Date(String(stored.expires_at)) < new Date()) throw new AuthError("refresh token expired");

      const user = await getDoc("users", String(stored.user_id));
      if (!user || user.banned) throw new AuthError("account not found or suspended");

      await patchDoc("refresh_tokens", String(stored.id), { revoked: 1 });

      const { accessToken, refreshRaw } = await issueTokens(req, String(user.uid), String(user.email), String(user.role), ip);
      return new Response(JSON.stringify({ success: true, user: userPayload(user), accessToken }), {
        status: 200,
        headers: { ...authCors(req), "Content-Type": "application/json", "Set-Cookie": rtCookie(refreshRaw, 7 * 86400) },
      });
    }

    // ── logout ──────────────────────────────────────────────────────────────
    if (action === "logout") {
      const cookies = req.headers.get("cookie") || "";
      const rt = cookies.match(/(?:^|;\s*)rt=([^;]+)/)?.[1];
      if (rt) {
        const rtHash = await hashToken(rt);
        const rows = await queryDocs("refresh_tokens", [["token_hash", "=", rtHash]]);
        if (rows[0]) await patchDoc("refresh_tokens", String(rows[0].id), { revoked: 1 });
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { ...authCors(req), "Content-Type": "application/json", "Set-Cookie": rtCookie("", 0) },
      });
    }

    // ── me ───────────────────────────────────────────────────────────────────
    if (action === "me") {
      const { uid } = await verifyJwtRequest(req);
      const user = await getDoc("users", uid);
      if (!user) throw new AuthError("user not found", 404);
      return json(req, { success: true, user: userPayload(user) });
    }

    // ── update-profile ───────────────────────────────────────────────────────
    if (action === "update-profile") {
      const { uid } = await verifyJwtRequest(req);
      const { displayName } = await req.json();
      if (!displayName) throw new AuthError("displayName required", 400);
      const name = cleanLine(displayName, 100);
      if (!name) throw new AuthError("displayName required", 400);
      await patchDoc("users", uid, { display_name: name, updated_at: NOW_ISO() });
      const user = await getDoc("users", uid);
      return json(req, { success: true, user: userPayload(user!) });
    }

    // ── forgot-password ───────────────────────────────────────────────────────
    if (action === "forgot-password") {
      const { email } = await req.json();
      if (!email) throw new AuthError("email required", 400);
      requireMail();
      const rows = await queryDocs("users", [["email", "=", String(email).toLowerCase()]]);
      const user = rows[0];
      // Same answer whether or not the account exists (no enumeration), and
      // repeated requests inside the cooldown don't send more mail.
      if (!user || user.banned || (await cooldownLeft("reset", String(user.uid))) > 0) return json(req, { success: true });
      await sendAuthEmail(req, "reset", user);
      return json(req, { success: true });
    }

    // ── send-verification (signed-in, unverified user asks for the email again) ──
    if (action === "send-verification") {
      const { uid } = await verifyJwtRequest(req);
      const user = await getDoc("users", uid);
      if (!user) throw new AuthError("user not found", 404);
      if (Number(user.email_verified) === 1) return json(req, { success: true, alreadyVerified: true });
      requireMail();
      const wait = await cooldownLeft("verify", uid);
      if (wait > 0) throw new HttpError(429, "RATE_LIMITED", `กรุณารอ ${Math.ceil(wait / 1000)} วินาทีก่อนส่งอีกครั้ง`, { retryAfterMs: wait });
      await sendAuthEmail(req, "verify", user);
      return json(req, { success: true });
    }

    // ── send-email-link (passwordless sign-in) ────────────────────────────────
    if (action === "send-email-link") {
      const { email } = await req.json();
      if (!email) throw new AuthError("email required", 400);
      requireMail();
      const rows = await queryDocs("users", [["email", "=", String(email).toLowerCase()]]);
      const user = rows[0];
      if (!user || user.banned || (await cooldownLeft("signin", String(user.uid))) > 0) return json(req, { success: true });
      await sendAuthEmail(req, "signin", user);
      return json(req, { success: true });
    }

    // ── email-link-login (the link from send-email-link) ──────────────────────
    if (action === "email-link-login") {
      const { token } = await req.json();
      const row = await consumableToken("signin", token);
      const user = await getDoc("users", String(row.user_id));
      if (!user) throw new AuthError("account not found");
      if (user.banned) throw new AuthError("account suspended");
      // Opening the link proves the mailbox is theirs.
      await runTransaction(async (t) => {
        t.patch("email_login_tokens", String(row.id), { used: 1 });
        if (Number(user.email_verified) !== 1) t.patch("users", String(user.uid), { email_verified: 1, updated_at: NOW_ISO() });
      });
      user.email_verified = 1;
      const { accessToken, refreshRaw } = await issueTokens(req, String(user.uid), String(user.email), String(user.role), ip);
      return new Response(JSON.stringify({ success: true, user: userPayload(user), accessToken }), {
        status: 200,
        headers: { ...authCors(req), "Content-Type": "application/json", "Set-Cookie": rtCookie(refreshRaw, 7 * 86400) },
      });
    }

    // ── reset-password ────────────────────────────────────────────────────────
    if (action === "reset-password") {
      const { token, password } = await req.json();
      if (!token || !password) throw new AuthError("token and password required", 400);
      if (String(password).length < 6) throw new AuthError("password too short", 400);
      const prt = await consumableToken("reset", token);

      const hash = await hashPassword(String(password));
      await runTransaction(async (t) => {
        t.patch("users", String(prt.user_id), { password_hash: hash, updated_at: NOW_ISO() });
        t.patch("password_reset_tokens", String(prt.id), { used: 1 });
      });
      // Revoke all refresh tokens for this user
      const rts = await queryDocs("refresh_tokens", [["user_id", "=", String(prt.user_id)], ["revoked", "=", 0]]);
      for (const r of rts) await patchDoc("refresh_tokens", String(r.id), { revoked: 1 });

      return json(req, { success: true });
    }

    // ── verify-email ──────────────────────────────────────────────────────────
    if (action === "verify-email") {
      const { token } = await req.json();
      const evt = await consumableToken("verify", token);

      await runTransaction(async (t) => {
        t.patch("users", String(evt.user_id), { email_verified: 1, updated_at: NOW_ISO() });
        t.patch("email_verification_tokens", String(evt.id), { used: 1 });
      });
      return json(req, { success: true });
    }

    // ── google-callback ───────────────────────────────────────────────────────
    if (action === "google-callback") {
      const { idToken } = await req.json();
      if (!idToken) throw new AuthError("idToken required", 400);

      const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(String(idToken))}`);
      if (!r.ok) throw new AuthError("invalid Google token");
      const g = await r.json() as Record<string, string>;
      if (!g.sub || !g.email) throw new AuthError("invalid Google token payload");
      // Reject ID tokens issued to other apps (set GOOGLE_CLIENT_ID in wrangler.toml [vars]).
      const expectedAud = Deno.env.get("GOOGLE_CLIENT_ID");
      if (expectedAud && g.aud !== expectedAud) throw new AuthError("invalid Google token audience");

      let existing = await queryDocs("users", [["google_id", "=", g.sub]]);
      let user = existing[0];

      if (!user) {
        const byEmail = await queryDocs("users", [["email", "=", g.email.toLowerCase()]]);
        if (byEmail.length) {
          user = byEmail[0];
          await patchDoc("users", String(user.uid), { google_id: g.sub, updated_at: NOW_ISO() });
        } else {
          const uid = newId();
          const now = NOW_ISO();
          await setDoc("users", uid, {
            uid,
            email: g.email.toLowerCase(),
            display_name: g.name || g.email.split("@")[0],
            role: "user",
            banned: 0,
            email_verified: 1,
            google_id: g.sub,
            created_at: now,
            updated_at: now,
          });
          user = (await getDoc("users", uid))!;
        }
      }

      if (user.banned) throw new AuthError("account suspended");

      const { accessToken, refreshRaw } = await issueTokens(req, String(user.uid), String(user.email), String(user.role), ip);
      return new Response(JSON.stringify({ success: true, user: userPayload(user), accessToken }), {
        status: 200,
        headers: { ...authCors(req), "Content-Type": "application/json", "Set-Cookie": rtCookie(refreshRaw, 7 * 86400) },
      });
    }

    // ── impersonate ───────────────────────────────────────────────────────────
    if (action === "impersonate") {
      const caller = await liveStaff(req);
      if (caller.role !== "owner") throw new AuthError("owner only", 403);
      const { uid } = await req.json();
      if (!uid) throw new AuthError("uid required", 400);
      const target = await getDoc("users", String(uid));
      if (!target) throw new AuthError("user not found", 404);
      // Short-lived 5-min token with role of target
      // Override exp to 5 min — re-sign with custom payload
      const shortToken = await (async () => {
        const JWT_SECRET_VAL = Deno.env.get("JWT_SECRET") || "";
        const b64u = (s: string) => btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
        const iat = Math.floor(Date.now() / 1000);
        const header = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
        const payload = b64u(JSON.stringify({ uid: target.uid, email: target.email, role: target.role, iat, exp: iat + 300, impersonated: true }));
        const unsigned = `${header}.${payload}`;
        const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(JWT_SECRET_VAL), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
        const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(unsigned));
        const sig = btoa(String.fromCharCode(...new Uint8Array(sigBuf))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
        return `${unsigned}.${sig}`;
      })();
      await audit(req, caller, "impersonate", String(target.email || target.uid), `เข้าสู่ระบบแทนผู้ใช้ (${target.role || "user"}) — token 5 นาที`);
      return json(req, { success: true, user: userPayload(target), accessToken: shortToken });
    }

    // ── admin-set-role ────────────────────────────────────────────────────────
    if (action === "admin-set-role") {
      const caller = await liveStaff(req);
      requireRole(caller.role, ["owner", "admin"]);
      const { uid, role } = await req.json();
      if (!uid || !role) throw new AuthError("uid and role required", 400);
      if (!VALID_ROLES.includes(role as UserRole)) throw new AuthError("invalid role", 400);
      // Only owners may grant owner/admin or change an existing owner/admin.
      const target = await getDoc("users", String(uid));
      if (!target) throw new AuthError("user not found", 404);
      // Changing your own role could lock the shop out of its last owner/admin.
      if (String(uid) === caller.uid) throw new AuthError("you cannot change your own role", 403);
      const privileged = ["owner", "admin"];
      if (caller.role !== "owner" && (privileged.includes(String(role)) || privileged.includes(String(target.role)))) {
        throw new AuthError("only owner can assign or change owner/admin roles", 403);
      }
      await patchDoc("users", String(uid), { role: String(role), updated_at: NOW_ISO() });
      await audit(req, caller, "role_change", String(target.email || uid), `เปลี่ยนยศ ${target.role || "user"} → ${role}`);
      return json(req, { success: true });
    }

    // ── change-password (authenticated user changes own password) ────────────
    if (action === "change-password") {
      const { uid } = await verifyJwtRequest(req);
      const { currentPassword, newPassword } = await req.json();
      if (!newPassword || String(newPassword).length < 6) throw new AuthError("new password too short (min 6)", 400);
      const user = await getDoc("users", uid);
      if (!user) throw new AuthError("user not found", 404);
      if (!user.password_hash) {
        // Google-only account — they can set a password but don't need to verify one
        if (currentPassword) throw new AuthError("Google account: leave currentPassword empty to set a new password", 400);
      } else {
        if (!currentPassword) throw new AuthError("currentPassword required", 400);
        const ok = await verifyPassword(String(currentPassword), String(user.password_hash));
        if (!ok) throw new AuthError("incorrect current password", 401);
      }
      const hash = await hashPassword(String(newPassword));
      await patchDoc("users", uid, { password_hash: hash, updated_at: NOW_ISO() });
      // Revoke all refresh tokens so other sessions are invalidated
      const rts = await queryDocs("refresh_tokens", [["user_id", "=", uid], ["revoked", "=", 0]]);
      for (const r of rts) await patchDoc("refresh_tokens", String(r.id), { revoked: 1 });
      return json(req, { success: true });
    }

    // ── admin-reset-password ──────────────────────────────────────────────────
    if (action === "admin-reset-password") {
      const caller = await liveStaff(req);
      requireRole(caller.role, ["owner", "admin"]);
      const { uid, newPassword } = await req.json();
      if (!uid || !newPassword) throw new AuthError("uid and newPassword required", 400);
      if (String(newPassword).length < 6) throw new AuthError("password too short", 400);

      const target = await getDoc("users", String(uid));
      if (!target) throw new AuthError("user not found", 404);
      // Admins may reset only users below them (not another admin or the owner).
      if (caller.role !== "owner" && ["owner", "admin"].includes(String(target.role))) {
        throw new AuthError("only the owner can reset an owner/admin password", 403);
      }

      const hash = await hashPassword(String(newPassword));
      await patchDoc("users", String(uid), { password_hash: hash, updated_at: NOW_ISO() });
      // Revoke all refresh tokens
      const rts = await queryDocs("refresh_tokens", [["user_id", "=", String(uid)], ["revoked", "=", 0]]);
      for (const r of rts) await patchDoc("refresh_tokens", String(r.id), { revoked: 1 });

      await insertDoc("activity_logs", {
        id: newId(),
        user_id: caller.uid,
        action: "admin_reset_password",
        details: `Reset password for uid=${uid}`,
        ip,
        created_at: NOW_ISO(),
      });
      return json(req, { success: true });
    }

    throw new AuthError(`unknown action: ${action}`, 404);
  } catch (err) {
    if (err instanceof HttpError) return errorResponse(err, "auth");
    // Anything that isn't a deliberate auth failure (D1 down, bad JSON, …) is
    // logged; it used to vanish into a generic 401.
    if (!(err instanceof AuthError)) console.error(`[auth] ${action} failed:`, err);
    return authErrorResponse(err);
  }
}

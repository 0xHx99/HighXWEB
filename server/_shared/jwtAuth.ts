// Custom JWT auth — replaces firebaseAuth.ts
// Verifies HMAC-SHA256 JWTs signed with JWT_SECRET env var.

import { getDoc } from "./d1.ts";
import { errorResponse } from "./http.ts";

// Treat the committed placeholder / short values as unset so a misconfigured
// deploy fails closed instead of signing tokens with a public secret.
const JWT_SECRET = () => {
  const s = Deno.env.get("JWT_SECRET") || "";
  return s.length >= 32 && !s.startsWith("REPLACE_WITH") ? s : "";
};

export { corsHeaders } from "./http.ts";

export class AuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

// ─── Encoding helpers ────────────────────────────────────────────────────────

const b64u = (s: string) => btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const b64uDecode = (s: string) => {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  return atob(s);
};

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

// ─── Token signing ───────────────────────────────────────────────────────────

export async function signAccessToken(uid: string, email: string, role: string): Promise<string> {
  const secret = JWT_SECRET();
  if (!secret) throw new AuthError("JWT_SECRET not configured", 500);
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + 15 * 60;
  const header = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64u(JSON.stringify({ uid, email, role, iat, exp }));
  const unsigned = `${header}.${payload}`;
  const key = await hmacKey(secret);
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(unsigned));
  const sig = btoa(String.fromCharCode(...new Uint8Array(sigBuf))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${unsigned}.${sig}`;
}

export function signRefreshToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashToken(token: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ─── Token verification ──────────────────────────────────────────────────────

export async function verifyIdToken(token: string): Promise<{ uid: string; email: string; role: string }> {
  if (!token) throw new AuthError("missing token");
  const secret = JWT_SECRET();
  if (!secret) throw new AuthError("JWT_SECRET not configured", 500);

  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError("malformed token");
  const [headerB64, payloadB64, sigB64] = parts;

  const header = JSON.parse(b64uDecode(headerB64));
  if (header.alg !== "HS256") throw new AuthError("unexpected alg");

  const payload = JSON.parse(b64uDecode(payloadB64));
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp < now) throw new AuthError("token expired");
  if (typeof payload.iat !== "number" || payload.iat > now + 60) throw new AuthError("token iat in future");
  if (!payload.uid) throw new AuthError("missing uid");

  const unsigned = `${headerB64}.${payloadB64}`;
  const key = await hmacKey(secret);
  const sigBytes = Uint8Array.from(atob(sigB64.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const ok = await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(unsigned));
  if (!ok) throw new AuthError("invalid signature");

  return { uid: String(payload.uid), email: String(payload.email || ""), role: String(payload.role || "user") };
}

export async function verifyJwtRequest(req: Request): Promise<{ uid: string; email: string; role: string }> {
  const auth = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  const token = auth.replace(/^Bearer\s+/i, "").trim();
  return verifyIdToken(token);
}

/** Access token from `body.idToken` (legacy callers) or the Authorization bearer header. */
export function requestToken(req: Request, body?: { idToken?: unknown } | null): string {
  const fromBody = body?.idToken ? String(body.idToken) : "";
  if (fromBody) return fromBody;
  const auth = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  return auth.replace(/^Bearer\s+/i, "").trim();
}


// ─── Role helpers ─────────────────────────────────────────────────────────────

/** The caller's current role from D1 — "" for unknown or banned users, so every role check fails for them. */
export async function getCallerRole(uid: string): Promise<string> {
  const user = await getDoc("users", uid);
  if (!user || Number(user.banned) === 1) return "";
  return String(user.role || "");
}

export interface LiveCaller { uid: string; email: string; name: string; role: string; banned: boolean }

/**
 * Verify the bearer token, then read role and ban state from D1. Access tokens
 * live 15 minutes, so the role inside the token can be stale (demoted, banned);
 * every privileged decision should use this instead of the token's claims.
 * Throws AuthError(401) for a missing/invalid token or a deleted user.
 */
export async function verifyLiveCaller(req: Request): Promise<LiveCaller> {
  const t = await verifyJwtRequest(req);
  const user = await getDoc("users", t.uid);
  if (!user) throw new AuthError("unauthorized", 401);
  const email = String(user.email || t.email || "");
  return { uid: t.uid, email, name: String(user.display_name || email.split("@")[0] || ""), role: String(user.role || "user"), banned: Number(user.banned) === 1 };
}

export function requireRole(role: string, allowed: string[]) {
  if (!allowed.includes(role)) {
    throw new AuthError(
      `insufficient permissions (need: ${allowed.join("|")}, got: ${role || "none"})`,
      403,
    );
  }
}

/** Auth failures keep their status (401/403…) in the standard error format. */
export function authErrorResponse(err: unknown) {
  if (err instanceof AuthError) return errorResponse(err, "auth");
  return errorResponse(new AuthError(err instanceof Error ? err.message : "unauthorized", 401), "auth");
}

// ─── Password hashing (PBKDF2-SHA256, 100k iterations) ───────────────────────

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMat = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
    keyMat,
    256,
  );
  const saltHex = Array.from(salt, (b) => b.toString(16).padStart(2, "0")).join("");
  const hashHex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
  return `pbkdf2$${saltHex}$${hashHex}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "pbkdf2") return false;
  const salt = Uint8Array.from(parts[1].match(/../g)!.map((h) => parseInt(h, 16)));
  const keyMat = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" },
    keyMat,
    256,
  );
  const hashHex = Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
  return hashHex === parts[2];
}

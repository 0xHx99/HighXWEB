// Standard API responses for every /api/* handler.
//
//   success: { success: true,  data: <payload>, error: null, message?: string }
//   failure: { success: false, data: null, error: { code, message, details? }, message }
//
// with a matching HTTP status (400/401/403/404/409/429/500…). Handlers may keep
// returning their older flat shapes through respond(); it converts them, so the
// whole API answers the same way. The browser unwraps the envelope in one place
// (fromEnvelope in src/lib/api.ts).

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, x-client-info",
};

export interface ApiError { code: string; message: string; details?: unknown }
export interface ApiEnvelope<T = unknown> { success: boolean; data: T | null; error: ApiError | null; message?: string }

/** Throw from anywhere in a handler; errorResponse() turns it into the right status. */
export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}

export const STATUS_FOR_CODE: Record<string, number> = {
  BAD_REQUEST: 400, VALIDATION_ERROR: 400, INVALID_INPUT: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403, BANNED: 403,
  NOT_FOUND: 404, UNKNOWN_ACTION: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409, DUPLICATE: 409, DUPLICATE_REF: 409, ALREADY_EXISTS: 409, IN_PROGRESS: 409, SLUG_TAKEN: 409,
  GONE: 410,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429, TOO_MANY_REQUESTS: 429, COOLDOWN: 429,
  INTERNAL_ERROR: 500, INTERNAL: 500,
  UPSTREAM_ERROR: 502, RETRY: 502,
  CONFIG_ERROR: 503, SERVICE_UNAVAILABLE: 503,
};

/** Best-effort code for a legacy plain-text error. */
export function codeForMessage(message: string): string {
  const m = message.toLowerCase();
  if (/^unauthori[sz]ed|not authenticated|missing token|invalid token|token expired|jwt/.test(m)) return "UNAUTHORIZED";
  if (/banned|ถูกระงับ/.test(m)) return "BANNED";
  if (/insufficient permissions|forbidden|not allowed|only (the )?(owner|admins?)|need (the )?\w+ role|owner only|ต้องมีสิทธิ์/.test(m)) return "FORBIDDEN";
  if (/unknown action/.test(m)) return "UNKNOWN_ACTION";
  if (/not found|no such|ไม่พบ/.test(m)) return "NOT_FOUND";
  if (/taken|already|duplicate|exists|ใช้ไปแล้ว|ซ้ำ/.test(m)) return "CONFLICT";
  if (/too many|rate limit|cooldown|บ่อยเกินไป/.test(m)) return "RATE_LIMITED";
  if (/method not allowed/.test(m)) return "METHOD_NOT_ALLOWED";
  if (/too large/.test(m)) return "PAYLOAD_TOO_LARGE";
  if (/not configured/.test(m)) return "CONFIG_ERROR";
  return "BAD_REQUEST";
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ENVELOPE_KEYS = new Set(["success", "ok", "data", "error", "message", "code", "details"]);

/** Already-standard bodies pass through unchanged. */
const isEnvelope = (b: Record<string, unknown>) =>
  typeof b.success === "boolean" && "data" in b && "error" in b && (b.error === null || isObj(b.error)) &&
  Object.keys(b).every((k) => ["success", "data", "error", "message"].includes(k));

/**
 * Convert any handler body into the standard envelope + status.
 * Legacy success: { success: true, ...payload } → data = payload. Legacy failure: { success:false, error:"…", code?,
 * ...extras } → error { code, message, details: extras }. `{ ok: boolean }` bodies
 * (cron/webhook style) are treated like success.
 */
export function normalize(body: unknown, status = 200): { body: ApiEnvelope; status: number } {
  if (!isObj(body)) return { body: { success: status < 400, data: body ?? null, error: null }, status };
  if (isEnvelope(body)) {
    const env = body as unknown as ApiEnvelope;
    const st = !env.success && status < 400 ? STATUS_FOR_CODE[env.error?.code || ""] ?? 400 : status;
    return { body: env, status: st };
  }

  const succeeded = typeof body.success === "boolean" ? body.success : typeof body.ok === "boolean" ? body.ok : status < 400;
  const message = typeof body.message === "string" ? body.message : undefined;

  if (succeeded) {
    const payload: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(body)) if (k !== "success" && k !== "error" && k !== "message") payload[k] = v;
    // Always the payload object, even when its only field is `data`, so the
    // client can restore the exact legacy shape.
    const data = Object.keys(payload).length ? payload : null;
    return { body: { success: true, data, error: null, ...(message ? { message } : {}) }, status };
  }

  // Failure
  let code = typeof body.code === "string" && body.code ? body.code : "";
  let msg = "";
  let details: unknown = body.details;
  if (isObj(body.error)) {
    code = String(body.error.code || code);
    msg = String(body.error.message || "");
    if (body.error.details !== undefined) details = body.error.details;
  } else if (typeof body.error === "string") {
    msg = body.error;
  } else if (typeof body.reason === "string") {
    msg = body.reason;
  }
  if (!msg) msg = message || "request failed";
  if (!code) code = /^[a-z][a-z0-9_]*$/.test(msg) ? msg.toUpperCase() : codeForMessage(msg);
  const extras: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) if (!ENVELOPE_KEYS.has(k) && k !== "reason") extras[k] = v;
  if (details === undefined && Object.keys(extras).length) details = extras;
  else if (isObj(details) && Object.keys(extras).length) details = { ...extras, ...details };

  const st = status >= 400 || (status > 200 && status < 300) ? status : STATUS_FOR_CODE[code] ?? 400;
  return {
    body: { success: false, data: null, error: { code, message: msg, ...(details !== undefined ? { details } : {}) }, message: message || msg },
    status: st,
  };
}

export function respond(body: unknown, status = 200, headers: HeadersInit = {}): Response {
  const n = normalize(body, status);
  return new Response(JSON.stringify(n.body), {
    status: n.status,
    headers: { ...corsHeaders, "Content-Type": "application/json", ...headers },
  });
}

export const ok = (data: unknown = null, message?: string, status = 200) =>
  respond({ success: true, data, error: null, ...(message ? { message } : {}) }, status);

export const fail = (status: number, code: string, message: string, details?: unknown) =>
  respond({ success: false, data: null, error: { code, message, ...(details !== undefined ? { details } : {}) } }, status);

/**
 * Any thrown value → response. HttpError/AuthError keep their status; anything
 * else is logged and answered with a generic 500 — internal messages (SQL,
 * stack details) never reach the client.
 */
export function errorResponse(e: unknown, context = "api"): Response {
  if (e instanceof HttpError) return fail(e.status, e.code, e.message, e.details);
  const maybe = e as { name?: string; status?: number; message?: string };
  if (maybe?.name === "AuthError" && typeof maybe.status === "number") {
    const st = maybe.status;
    const code = st === 401 ? "UNAUTHORIZED" : st === 403 ? (/banned/i.test(maybe.message || "") ? "BANNED" : "FORBIDDEN") : st === 404 ? "NOT_FOUND" : st === 409 ? "CONFLICT" : st === 429 ? "RATE_LIMITED" : st >= 500 ? "INTERNAL_ERROR" : "BAD_REQUEST";
    return fail(st, code, st >= 500 ? "internal error" : maybe.message || "request failed");
  }
  console.error(`[${context}]`, e);
  return fail(500, "INTERNAL_ERROR", "internal error");
}

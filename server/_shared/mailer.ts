// Transactional email (verification, password reset, sign-in links) via the
// Resend HTTP API — Workers can't open SMTP sockets, so an HTTP provider it is.
//
// Config (Pages secrets / .dev.vars):
//   RESEND_API_KEY  required to send anything
//   MAIL_FROM       "Brand <no-reply@your-domain>" — the domain must be verified in Resend
//   SITE_URL        public origin used in links (falls back to the admin's Site URL
//                   setting, then the request's own origin — never the Origin header,
//                   which the caller controls)
//
// Every failure is logged with the provider's status and answer, so a mail
// that "never arrived" can be traced in the Pages function logs.

import { getDoc } from "./d1.ts";

export type AuthMailKind = "verify" | "reset" | "signin";

export interface MailMessage { to: string; subject: string; html: string; text: string }
/** `code` is set when ok is false. (Not a discriminated union: the app tsconfig, which also
 *  type-checks server code imported by tests, runs without strictNullChecks.) */
export interface MailResult { ok: boolean; id?: string; code?: "MAIL_NOT_CONFIGURED" | "MAIL_REJECTED" | "MAIL_UNREACHABLE"; status?: number }

const RESEND_URL = "https://api.resend.com/emails";
const SEND_TIMEOUT_MS = 10_000;

export const mailConfigured = (): boolean => !!(Deno.env.get("RESEND_API_KEY") && Deno.env.get("MAIL_FROM"));

/** a***@example.com — for logs, so they don't collect customer addresses. */
export function maskEmail(email: string): string {
  const [user, domain] = String(email).split("@");
  if (!domain) return "***";
  return `${user.slice(0, 1)}***@${domain}`;
}

export async function sendMail(msg: MailMessage): Promise<MailResult> {
  const key = Deno.env.get("RESEND_API_KEY") || "";
  const from = Deno.env.get("MAIL_FROM") || "";
  if (!key || !from) {
    console.error(`[mailer] not configured (RESEND_API_KEY${key ? "" : " missing"}, MAIL_FROM${from ? "" : " missing"}) — "${msg.subject}" to ${maskEmail(msg.to)} not sent`);
    return { ok: false, code: "MAIL_NOT_CONFIGURED" };
  }
  try {
    const res = await fetch(RESEND_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [msg.to], subject: msg.subject, html: msg.html, text: msg.text }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    const body = await res.text().catch(() => "");
    if (!res.ok) {
      console.error(`[mailer] provider rejected "${msg.subject}" to ${maskEmail(msg.to)}: HTTP ${res.status} ${body.slice(0, 500)}`);
      return { ok: false, code: "MAIL_REJECTED", status: res.status };
    }
    let id: string | undefined;
    try { id = JSON.parse(body)?.id; } catch { /* id is optional */ }
    console.log(`[mailer] sent "${msg.subject}" to ${maskEmail(msg.to)}${id ? ` id=${id}` : ""}`);
    return { ok: true, id };
  } catch (e) {
    console.error(`[mailer] provider unreachable for "${msg.subject}" to ${maskEmail(msg.to)}:`, e instanceof Error ? e.message : e);
    return { ok: false, code: "MAIL_UNREACHABLE" };
  }
}

/** `https://host` (no trailing slash) for an http(s) URL, else null. */
export function originOf(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

/** Public origin for links in emails: SITE_URL → admin Site URL setting → this request's URL. */
export async function publicOrigin(req: Request): Promise<string> {
  const fromEnv = originOf(Deno.env.get("SITE_URL"));
  if (fromEnv) return fromEnv;
  try {
    const row = await getDoc("site_settings", "site");
    const s = typeof row?.data === "string" ? JSON.parse(row.data) : (row?.data as Record<string, unknown>) || {};
    const fromSettings = originOf(s.ogSiteUrl);
    if (fromSettings) return fromSettings;
  } catch { /* fall through */ }
  return new URL(req.url).origin;
}

/** Absolute link the login page handles: /login?mode=<kind>&token=<raw token>. */
export function authLink(origin: string, kind: AuthMailKind, token: string): string {
  const u = new URL("/login", origin);
  u.searchParams.set("mode", kind);
  u.searchParams.set("token", token);
  return u.toString();
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const COPY: Record<AuthMailKind, { subject: string; heading: string; body: string; button: string; ttl: string }> = {
  verify: { subject: "ยืนยันอีเมลของคุณ", heading: "ยืนยันอีเมล", body: "กดปุ่มด้านล่างเพื่อยืนยันอีเมลและเริ่มใช้งานบัญชีของคุณ", button: "ยืนยันอีเมล", ttl: "ลิงก์นี้ใช้ได้ 24 ชั่วโมง" },
  reset: { subject: "รีเซ็ตรหัสผ่าน", heading: "รีเซ็ตรหัสผ่าน", body: "มีคำขอรีเซ็ตรหัสผ่านสำหรับบัญชีนี้ กดปุ่มด้านล่างเพื่อตั้งรหัสผ่านใหม่", button: "ตั้งรหัสผ่านใหม่", ttl: "ลิงก์นี้ใช้ได้ 1 ชั่วโมง และใช้ได้ครั้งเดียว" },
  signin: { subject: "ลิงก์เข้าสู่ระบบ", heading: "เข้าสู่ระบบ", body: "กดปุ่มด้านล่างเพื่อเข้าสู่ระบบโดยไม่ต้องใช้รหัสผ่าน", button: "เข้าสู่ระบบ", ttl: "ลิงก์นี้ใช้ได้ 15 นาที และใช้ได้ครั้งเดียว" },
};

export function authEmail(kind: AuthMailKind, to: string, link: string, brand: string): MailMessage {
  const c = COPY[kind];
  const name = brand.trim() || "Account";
  const b = escapeHtml(name);
  const href = escapeHtml(link);
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f4f5;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#18181b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:12px;padding:32px">
<tr><td style="font-size:13px;color:#71717a;padding-bottom:8px">${b}</td></tr>
<tr><td style="font-size:20px;font-weight:700;padding-bottom:12px">${escapeHtml(c.heading)}</td></tr>
<tr><td style="font-size:14px;line-height:1.6;padding-bottom:24px">${escapeHtml(c.body)}</td></tr>
<tr><td style="padding-bottom:24px"><a href="${href}" style="display:inline-block;background:#18181b;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 20px;border-radius:8px">${escapeHtml(c.button)}</a></td></tr>
<tr><td style="font-size:12px;color:#71717a;line-height:1.6">${escapeHtml(c.ttl)}<br>ถ้าปุ่มกดไม่ได้ ให้คัดลอกลิงก์นี้ไปเปิดในเบราว์เซอร์:<br><a href="${href}" style="color:#2563eb;word-break:break-all">${href}</a></td></tr>
<tr><td style="font-size:12px;color:#a1a1aa;padding-top:24px">หากคุณไม่ได้ทำรายการนี้ ไม่ต้องทำอะไร — บัญชีของคุณยังปลอดภัย</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${name} — ${c.heading}\n\n${c.body}\n\n${link}\n\n${c.ttl}\nหากคุณไม่ได้ทำรายการนี้ ไม่ต้องทำอะไร`;
  return { to, subject: `${c.subject} — ${name}`, html, text };
}

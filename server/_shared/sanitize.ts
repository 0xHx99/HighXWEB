// Input cleaning for free text that users send and others later see (logs,
// notifications, reviews, names). React already escapes text, so this is
// defence in depth — and it keeps markup out of Discord webhooks (which already
// disable mentions), emails and CSV exports, which are not React.

// C0/C1 control characters except tab and newline, plus bidi overrides that can
// visually reorder text (e.g. disguise a file name or URL).
// Built from code points so this file stays plain ASCII (no invisible characters in source).
const span = (from: number, to: number) => `${String.fromCharCode(from)}-${String.fromCharCode(to)}`;
const CONTROL = new RegExp(`[${span(0x00, 0x08)}${span(0x0b, 0x0c)}${span(0x0e, 0x1f)}${span(0x7f, 0x9f)}${span(0x202a, 0x202e)}${span(0x2066, 0x2069)}]`, "g");
const TAGS = /<\/?[a-z!][^>]*>/gi;

/** Plain text: control chars and HTML tags removed, whitespace trimmed, length capped. */
export function cleanText(v: unknown, max = 2000): string {
  if (v == null) return "";
  return String(v).replace(CONTROL, "").replace(TAGS, "").trim().slice(0, max);
}

/** Single-line text (names, titles): like cleanText, with newlines collapsed to spaces. */
export function cleanLine(v: unknown, max = 200): string {
  return cleanText(v, max * 2).replace(/\s+/g, " ").trim().slice(0, max);
}

/**
 * Name safe to show publicly (reviews, leaderboards): the display name, or a
 * masked email local part ("so***") - never a full email address.
 */
export function publicName(name: unknown, email?: unknown): string {
  const mask = (s: string) => `${s.split("@")[0].slice(0, 2)}***`;
  const n = cleanLine(name, 100);
  if (n && !n.includes("@")) return n;
  if (n) return mask(n);
  const e = String(email || "");
  return e ? mask(e) : "ผู้ใช้";
}

/** IPv4 or IPv6 literal (what ip-geo caches are keyed by). */
export const isIpAddress = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 45 &&
  (/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(v) || /^[0-9a-f:]{2,45}$/i.test(v) && v.includes(":"));


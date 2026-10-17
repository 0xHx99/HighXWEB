import { fromEnvelope, getAccessToken } from "@/lib/api";

const API_BASE = (import.meta.env.VITE_API_BASE || "/api").replace(/\/+$/, "");

export type Row = Record<string, any>;

const camelKey = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** snake_case D1 row → camelCase (top-level keys only; JSON blobs are left intact). */
export function camelRow<T = Row>(row: Row | null | undefined): T {
  const out: Row = {};
  if (row) for (const [k, v] of Object.entries(row)) out[camelKey(k)] = v;
  return out as T;
}

export const camelRows = <T = Row>(rows: Row[] | null | undefined): T[] => (rows ?? []).map((r) => camelRow<T>(r));

/**
 * Coerce any stored timestamp to a Date. Handles ISO strings, SQLite
 * `datetime('now')` strings (UTC without a zone), epoch ms/seconds, Date,
 * and legacy Firestore Timestamp shapes found in imported data.
 */
export function toDate(v: unknown): Date | null {
  if (v == null || v === "") return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === "number") return new Date(v < 1e12 ? v * 1000 : v);
  if (typeof v === "string") {
    const s = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v) ? v.replace(" ", "T") + "Z" : v;
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof v === "object") {
    const o = v as any;
    if (typeof o.toDate === "function") return o.toDate();
    const secs = o.seconds ?? o._seconds;
    if (typeof secs === "number") return new Date(secs * 1000);
  }
  return null;
}

export const toMillis = (v: unknown): number => toDate(v)?.getTime() ?? 0;

async function dbFetch<T>(action: string, body?: unknown, accessToken?: string): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = accessToken ?? getAccessToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}/db?action=${action}`, {
    method: "POST",
    headers,
    credentials: "include",
    body: JSON.stringify(body ?? {}),
  });
  const data = fromEnvelope(await res.json().catch(() => ({})));
  if (!data?.success && data?.error) throw new Error(data.error);
  return data as T;
}

export const db = {
  async call<T = any>(action: string, body?: unknown, accessToken?: string): Promise<T> {
    return dbFetch<T>(action, body, accessToken);
  },
};

export async function getSettings(accessToken?: string): Promise<Record<string, any>> {
  return (await getSettingsWithAccess(accessToken)).settings;
}

/** Settings plus whether they include the admin-only fields (`full`). */
export async function getSettingsWithAccess(accessToken?: string): Promise<{ settings: Record<string, any>; full: boolean }> {
  const res = await dbFetch<{ settings: Record<string, any>; privateSettings?: Record<string, any>; full?: boolean }>(
    "get-settings",
    {},
    accessToken,
  );
  return { settings: { ...(res.settings || {}), ...(res.privateSettings || {}) }, full: res.full === true };
}

export async function saveSettings(
  patch: Record<string, any>,
  accessToken?: string,
): Promise<void> {
  await dbFetch("save-settings", { settings: patch }, accessToken);
}

export async function listUsers(
  opts: { page?: number; limit?: number; search?: string; role?: string; banned?: boolean; sort?: "newest" | "oldest" | "balance" | "role" },
  accessToken?: string,
): Promise<{ users: Record<string, any>[]; total: number }> {
  return dbFetch("list-users", opts, accessToken);
}

export async function banUser(uid: string, reason: string, accessToken?: string): Promise<void> {
  await dbFetch("ban-user", { uid, reason }, accessToken);
}

export async function unbanUser(uid: string, accessToken?: string): Promise<void> {
  await dbFetch("unban-user", { uid }, accessToken);
}

export async function getWallet(
  accessToken?: string,
  uid?: string,
): Promise<{ balance: number; lastTopUp?: string } | null> {
  const res = await dbFetch<{ wallet: { balance: number; lastTopUp?: string } | null }>(
    "get-wallet",
    uid ? { uid } : {},
    accessToken,
  );
  return res.wallet ?? null;
}

export async function getWalletLedger(
  accessToken?: string,
  opts?: { uid?: string; limit?: number; page?: number },
): Promise<{ entries: Record<string, any>[]; total: number }> {
  const res = await dbFetch<any>("get-wallet-ledger", opts ?? {}, accessToken);
  return { ...res, entries: camelRows(res.entries) };
}

export async function getAnnouncements(limit?: number): Promise<Row[]> {
  const res = await dbFetch<{ announcements: Row[] }>("get-announcements", { limit });
  return camelRows(res.announcements);
}

/** Create (no id) or update an announcement. Returns its id. */
export async function saveAnnouncement(announcement: Row): Promise<string> {
  const res = await dbFetch<{ id: string }>("save-announcement", announcement);
  return res.id;
}

export async function deleteAnnouncement(id: string): Promise<void> {
  await dbFetch("delete-announcement", { id });
}

export async function getNotifications(
  accessToken?: string,
): Promise<Record<string, any>[]> {
  const res = await dbFetch<{ notifications: Record<string, any>[] }>(
    "get-notifications",
    {},
    accessToken,
  );
  return res.notifications ?? [];
}

export async function markNotificationRead(
  id: string | { all: true },
  accessToken?: string,
): Promise<void> {
  const body = typeof id === "string" ? { id } : id;
  await dbFetch("mark-notification-read", body, accessToken);
}

export async function getUserBanStatus(
  uid: string,
  accessToken?: string,
): Promise<{ banned: boolean; bannedReason?: string }> {
  const res = await dbFetch<{ banned: boolean; bannedReason?: string }>(
    "get-user-ban-status",
    { uid },
    accessToken,
  );
  return { banned: res.banned ?? false, bannedReason: res.bannedReason };
}

export async function ipGeoGet(ip: string, accessToken?: string): Promise<Record<string, any> | null> {
  const res = await dbFetch<{ geo: Record<string, any> | null }>("ip-geo-get", { ip }, accessToken);
  return res.geo ?? null;
}

export async function ipGeoSet(ip: string, geo: Record<string, any>, accessToken?: string): Promise<void> {
  await dbFetch("ip-geo-set", { ip, geo }, accessToken).catch(() => {});
}

export interface LedgerEntry {
  type: string;
  amount: number;
  description: string;
  userId: string;
  userEmail?: string | null;
  userName?: string | null;
  refId?: string;
  method?: string;
  meta?: Record<string, any>;
  actorId?: string;
  actorName?: string;
  requireUniqueRefId?: boolean;
}

export interface LedgerResult {
  balanceBefore: number;
  balanceAfter: number;
  ledgerId: string;
}

export async function applyLedger(
  entry: LedgerEntry,
  accessToken?: string,
): Promise<LedgerResult> {
  return dbFetch<LedgerResult>("apply-ledger", entry, accessToken);
}

export async function recordLedgerOnly(
  entry: LedgerEntry & { balanceBefore?: number; balanceAfter?: number },
  accessToken?: string,
): Promise<void> {
  await dbFetch("record-ledger-only", entry, accessToken).catch(() => {});
}

export async function safeAddHistory(
  collectionName: string,
  payload: Record<string, any>,
  accessToken?: string,
): Promise<void> {
  await dbFetch("safe-add-history", { collectionName, payload }, accessToken).catch(() => {});
}

export async function addTopUpHistory(
  payload: Record<string, any>,
  accessToken?: string,
): Promise<void> {
  await dbFetch("add-topup-history", payload, accessToken);
}

export async function flushTopUpHistoryBatch(
  items: Record<string, any>[],
  accessToken?: string,
): Promise<void> {
  await dbFetch("flush-topup-history", { items }, accessToken);
}

export async function getClaimHistory(
  accessToken?: string,
  opts?: { page?: number; limit?: number; productId?: string; dateFrom?: string; dateTo?: string },
): Promise<{ claims: Record<string, any>[]; total: number }> {
  const res = await dbFetch<any>("get-claim-history", opts ?? {}, accessToken);
  return { ...res, claims: camelRows(res.claims) };
}

export async function adminGetClaimHistory(
  opts: { page?: number; limit?: number; userId?: string; productId?: string; dateFrom?: string; dateTo?: string },
  accessToken?: string,
): Promise<{ claims: Record<string, any>[]; total: number }> {
  const res = await dbFetch<any>("admin-claim-history", opts, accessToken);
  return { ...res, claims: camelRows(res.claims) };
}

export interface TopUpSummary { pending: number; completed: number; rejected: number; completedAmount: number }

export async function adminGetTopUpHistory(
  opts: {
    page?: number; limit?: number; userId?: string; status?: string; dateFrom?: string; dateTo?: string;
    /** pending | completed | rejected (see TOPUP_STATUS_GROUPS on the server) */
    statusGroup?: string; method?: string; search?: string;
    /** also return per-status-group counts and the completed amount */
    withSummary?: boolean;
  },
  accessToken?: string,
): Promise<{ topups: Record<string, any>[]; total: number; summary?: TopUpSummary }> {
  const res = await dbFetch<any>("admin-topup-history", opts, accessToken);
  return { ...res, topups: camelRows(res.topups) };
}

export async function adminGetWheelHistory(
  opts: { limit?: number; userId?: string; wheelId?: string },
  accessToken?: string,
): Promise<{ spins: Record<string, any>[]; claims: Record<string, any>[] }> {
  const res = await dbFetch<any>("admin-wheel-history", opts, accessToken);
  return { spins: camelRows(res.spins), claims: camelRows(res.claims) };
}

export async function adminGetActivityLogs(
  opts: {
    page?: number; limit?: number; userId?: string; action?: string;
    /** admin uid, or part of their email / name */
    actor?: string; target?: string; dateFrom?: string; dateTo?: string; staffOnly?: boolean;
    /** also return the distinct action names (for a filter dropdown) */
    withActions?: boolean;
  },
  accessToken?: string,
): Promise<{ logs: Record<string, any>[]; total: number; actions?: string[] }> {
  const res = await dbFetch<any>("admin-activity-logs", opts, accessToken);
  return { ...res, logs: camelRows(res.logs) };
}

export async function adminGetCustomerBalances(
  opts: { page?: number; limit?: number; search?: string; minBalance?: number },
  accessToken?: string,
): Promise<{ balances: Record<string, any>[]; total: number }> {
  const res = await dbFetch<any>("admin-customer-balances", opts, accessToken);
  return { ...res, balances: camelRows(res.balances) };
}

export async function adminGetKeys(
  opts: { page?: number; limit?: number; productId?: string; durationId?: string; claimed?: boolean; search?: string },
  accessToken?: string,
): Promise<{ keys: Record<string, any>[]; total: number }> {
  const res = await dbFetch<any>("admin-keys", opts, accessToken);
  return { ...res, keys: camelRows(res.keys) };
}

export async function adminGetArchivedKeys(
  opts: { page?: number; limit?: number; productId?: string; search?: string },
  accessToken?: string,
): Promise<{ keys: Record<string, any>[]; total: number }> {
  const res = await dbFetch<any>("admin-archived-keys", opts, accessToken);
  return { ...res, keys: camelRows(res.keys) };
}

export async function adminGetKeyImportLogs(
  accessToken?: string,
  limit = 50,
): Promise<{ logs: Record<string, any>[] }> {
  const res = await dbFetch<any>("admin-key-import-logs", { limit }, accessToken);
  return { ...res, logs: camelRows(res.logs) };
}

export async function adminGetReconcile(
  opts: { page?: number; limit?: number; userId?: string; type?: string; dateFrom?: string; dateTo?: string },
  accessToken?: string,
): Promise<{ entries: Record<string, any>[]; total: number }> {
  const res = await dbFetch<any>("admin-reconcile", opts, accessToken);
  return { ...res, entries: camelRows(res.entries) };
}

// ── Users ─────────────────────────────────────────────────────────────────────

export interface UserRow {
  uid: string;
  email: string;
  displayName: string;
  role: string;
  banned: boolean;
  bannedReason?: string | null;
  bannedAt?: string | null;
  referredBy?: string | null;
  createdAt?: string;
}

const toUserRow = (r: Row): UserRow => {
  const u = camelRow<Row>(r);
  return { ...u, uid: u.uid, email: u.email || "", displayName: u.displayName || "", role: u.role || "user", banned: !!u.banned } as UserRow;
};

/** Every user (staff only). Cached briefly and shared across admin views. */
export async function getAllUsers(force = false): Promise<UserRow[]> {
  const { cachedQuery, invalidateCache } = await import("@/lib/queryCache");
  if (force) invalidateCache("users:all");
  return cachedQuery("users:all", async () => {
    const res = await dbFetch<{ users: Row[] }>("admin-all-users");
    return (res.users ?? []).map(toUserRow);
  }, 60_000);
}

export async function findUser(by: { email?: string; uid?: string }): Promise<UserRow | null> {
  const res = await dbFetch<{ user: Row | null }>("find-user", by);
  return res.user ? toUserRow(res.user) : null;
}

export async function acceptTerms(termsVersion: number, privacyVersion: number): Promise<void> {
  await dbFetch("accept-terms", { termsVersion, privacyVersion });
}

export async function getMyStats(): Promise<{ totalSpend: number; referralCount: number; referralEarned: number }> {
  return dbFetch("my-stats");
}

export async function getMyReferrals(): Promise<{ referrals: Row[]; totalEarned: number }> {
  const res = await dbFetch<{ referrals: Row[]; totalEarned: number }>("my-referrals");
  return { referrals: camelRows(res.referrals), totalEarned: Number(res.totalEarned || 0) };
}

export async function getReferralLeaderboard(): Promise<{ uid: string; displayName: string; count: number }[]> {
  const res = await dbFetch<{ entries: Row[] }>("referral-leaderboard");
  return camelRows(res.entries) as { uid: string; displayName: string; count: number }[];
}

/** Links the account to a referrer; the rewards are paid on this account's first purchase. */
export async function applyReferral(code: string): Promise<void> {
  await dbFetch("apply-referral", { code });
}

// ── Notifications (write) ─────────────────────────────────────────────────────

export async function addNotification(n: { type: string; title: string; message: string; link?: string }): Promise<string> {
  const res = await dbFetch<{ id: string }>("add-notification", n);
  return res.id;
}

export async function clearNotifications(id?: string): Promise<void> {
  await dbFetch("clear-notifications", id ? { id } : {});
}

// ── Admin user tools ──────────────────────────────────────────────────────────

export async function adminAdjustCredit(opts: {
  userId: string; amount: number; note?: string; attemptId?: string; actorName?: string;
}): Promise<LedgerResult> {
  return dbFetch<LedgerResult>("admin-adjust-credit", opts);
}

export async function adminLegacySpend(opts: { userId: string; amount: number; note?: string; actorName?: string }): Promise<void> {
  await dbFetch("admin-legacy-spend", opts);
}

export async function adminResetCooldown(userId: string, productId?: string): Promise<number> {
  const res = await dbFetch<{ deleted: number }>("admin-reset-cooldown", { userId, productId });
  return Number(res.deleted || 0);
}

// ── Keys & claims ─────────────────────────────────────────────────────────────

/** Firestore-Timestamp-like wrapper so legacy `.seconds` / `.toDate()` call sites keep working. */
export interface TimestampLike {
  seconds: number;
  nanoseconds: number;
  toDate(): Date;
  toMillis(): number;
}

export function toTimestamp(v: unknown): TimestampLike | null {
  const d = toDate(v);
  if (!d) return null;
  const ms = d.getTime();
  return { seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6, toDate: () => new Date(ms), toMillis: () => ms };
}

export interface KeyDoc {
  id: string;
  key: string;
  productId: string;
  durationId: string;
  productName?: string;
  durationLabel?: string;
  claimed: boolean;
  claimedBy?: string;
  claimedByEmail?: string;
  claimedByName?: string;
  claimedAt: TimestampLike | null;
  createdAt?: string;
  batchId?: string;
  claimMessage?: string;
  claimNote?: string;
  price?: number;
  purchaseType?: string;
}

/** A `keys` row from admin-keys → the shape the key pages used with Firestore. */
export function toKeyDoc(r: Row): KeyDoc {
  return {
    ...r,
    id: r.id,
    key: r.keyValue ?? r.key ?? "",
    productId: r.productId,
    durationId: r.durationId,
    claimed: !!r.claimed,
    claimedByEmail: r.claimerEmail ?? r.claimedByEmail ?? undefined,
    claimedByName: r.claimedByName ?? r.claimerName ?? undefined,
    claimedAt: toTimestamp(r.claimedAt),
    price: r.price == null ? undefined : Number(r.price),
  } as KeyDoc;
}

/** A `claim_history` row → the claimed-key shape (key, claimedBy, claimedAt…). */
export function claimToKeyDoc(r: Row): KeyDoc {
  return {
    ...r,
    id: r.keyId || r.id,
    key: r.keyValue ?? "",
    productId: r.productId,
    durationId: r.durationId,
    claimed: true,
    claimedBy: r.userId,
    claimedByEmail: r.userEmail ?? undefined,
    claimedByName: r.userName ?? undefined,
    claimedAt: toTimestamp(r.claimedAt || r.createdAt),
    price: r.price == null ? undefined : Number(r.price),
  } as KeyDoc;
}

/** All of the caller's claims (newest first), optionally for one product. */
export async function getMyClaims(productId?: string): Promise<KeyDoc[]> {
  const out: KeyDoc[] = [];
  for (let page = 1; ; page++) {
    const { claims, total } = await getClaimHistory(undefined, { page, limit: 500, productId });
    out.push(...claims.map(claimToKeyDoc));
    if (!claims.length || out.length >= total) break;
  }
  return out;
}

/** Every key (staff). Pages through admin-keys. */
export async function adminGetAllKeys(filter: { productId?: string; claimed?: boolean } = {}): Promise<KeyDoc[]> {
  const out: KeyDoc[] = [];
  for (let page = 1; ; page++) {
    const { keys, total } = await adminGetKeys({ ...filter, page, limit: 1000 });
    out.push(...keys.map(toKeyDoc));
    if (!keys.length || out.length >= total) break;
  }
  return out;
}

export async function adminImportKeys(opts: {
  productId: string; durationId: string; keys: string[]; source?: string; productName?: string; durationLabel?: string;
}): Promise<{ added: number; duplicates: number; logId: string | null }> {
  return dbFetch("admin-import-keys", opts);
}

export async function adminDeleteKeys(ids: string[], opts: { onlyUnclaimed?: boolean; target?: string } = {}): Promise<number> {
  const res = await dbFetch<{ deleted: number }>("admin-delete-keys", { ids, ...opts });
  return Number(res.deleted || 0);
}

export interface StockSummaryRow { productId: string; durationId: string; productName: string; durationLabel: string; available: number; sold: number }

/** Available vs sold keys per product/duration, counted live. */
export async function adminStockSummary(): Promise<StockSummaryRow[]> {
  const res = await dbFetch<{ rows: Record<string, unknown>[] }>("admin-stock-summary", {});
  return camelRows<Record<string, unknown>>(res.rows).map((r) => ({
    productId: String(r.productId ?? ""), durationId: String(r.durationId ?? ""),
    productName: String(r.productName ?? ""), durationLabel: String(r.durationLabel ?? ""),
    available: Number(r.available) || 0, sold: Number(r.sold) || 0,
  }));
}

/** Correct an unsold key's value (sold keys can't be edited). */
export async function adminUpdateKey(id: string, keyValue: string): Promise<void> {
  await dbFetch("admin-update-key", { id, keyValue });
}

export async function adminArchiveClaimedKeys(olderThanDays = 90): Promise<number> {
  const res = await dbFetch<{ archived: number }>("admin-archive-claimed-keys", { olderThanDays });
  return Number(res.archived || 0);
}

export async function adminDeleteImportLog(id: string, deleteKeys: boolean): Promise<number> {
  const res = await dbFetch<{ deleted: number }>("admin-delete-import-log", { id, deleteKeys });
  return Number(res.deleted || 0);
}

export async function adminMoveImportLog(opts: {
  id: string; productId: string; durationId: string; productName?: string; durationLabel?: string;
}): Promise<number> {
  const res = await dbFetch<{ moved: number }>("admin-move-import-log", opts);
  return Number(res.moved || 0);
}

/** Every top-up row with the given status (staff). Pages through admin-topup-history. */
export async function adminGetAllTopUps(status?: string): Promise<Row[]> {
  const out: Row[] = [];
  for (let page = 1; ; page++) {
    const { topups, total } = await adminGetTopUpHistory({ page, limit: 500, status });
    out.push(...topups);
    if (!topups.length || out.length >= total) break;
  }
  return out;
}

// ── Thunder quota snapshots ───────────────────────────────────────────────────

export async function saveThunderUsage(date: string, used: number, remaining: number): Promise<void> {
  await dbFetch("thunder-usage-save", { date, used, remaining });
}

export async function getThunderUsageHistory(): Promise<{ date: string; used: number; remaining: number }[]> {
  const res = await dbFetch<{ history: { date: string; used: number; remaining: number }[] }>("thunder-usage-history");
  return res.history ?? [];
}

// ── Top-up & wallet history ───────────────────────────────────────────────────

const parseMeta = (v: unknown): Row => {
  if (v && typeof v === "object") return v as Row;
  if (typeof v === "string" && v.startsWith("{")) { try { return JSON.parse(v); } catch { /* fallthrough */ } }
  return {};
};

/** A `top_up_history` row → the Firestore topUpHistory shape (meta fields flattened). */
export function toTopUpDoc(r: Row): Row {
  const row = camelRow<Row>(r);
  const meta = parseMeta(row.meta);
  const method = String(row.method || meta.method || row.type || "").replace(/^topup_/, "");
  return {
    ...meta,
    ...row,
    method,
    transRef: row.refId ?? meta.transRef,
    errorMessage: meta.errorMessage ?? row.error ?? undefined,
    createdAt: toTimestamp(row.createdAt),
    reviewedAt: toTimestamp(row.reviewedAt),
    needsManualReview: row.status === "failed_after_redeem" && row.source === "server" && !row.reviewStatus,
  };
}

export const toWalletTxDoc = (r: Row): Row => {
  const row = camelRow<Row>(r);
  return { ...row, createdAt: toTimestamp(row.createdAt) };
};

export async function getMyTopUps(limit = 100): Promise<Row[]> {
  const res = await dbFetch<{ topups: Row[] }>("my-topup-history", { limit });
  return (res.topups ?? []).map(toTopUpDoc);
}

export async function getMyWalletTransactions(limit = 100): Promise<Row[]> {
  const res = await dbFetch<{ transactions: Row[] }>("my-wallet-transactions", { limit });
  return (res.transactions ?? []).map(toWalletTxDoc);
}

export async function adminGetWalletTransactions(limit = 200): Promise<Row[]> {
  const res = await dbFetch<{ transactions: Row[] }>("admin-wallet-transactions", { limit });
  return (res.transactions ?? []).map(toWalletTxDoc);
}

export async function adminGetReviewQueue(): Promise<Row[]> {
  const res = await dbFetch<{ records: Row[] }>("admin-review-queue");
  return (res.records ?? []).map(toTopUpDoc);
}

export async function adminReviewTopUp(
  id: string,
  decision: "approve" | "reject",
  opts: { reason?: string; actorName?: string } = {},
): Promise<void> {
  await dbFetch("admin-review-topup", { id, decision, ...opts });
}

export async function logSlipVerificationApi(entry: Row): Promise<void> {
  await dbFetch("log-slip-verification", entry);
}

export async function selfCheckAutoBan(): Promise<{ banned: boolean; reason?: string }> {
  return dbFetch("self-check-auto-ban");
}

// ── Wheel ─────────────────────────────────────────────────────────────────────

/** wheel_claims / wheel_spins row → Firestore-era shape (key, claimedAt/at as timestamps). */
export function toWheelDoc(r: Row): Row {
  const row = camelRow<Row>(r);
  return {
    ...row,
    key: row.keyValue ?? row.productKey ?? row.key,
    claimedAt: toTimestamp(row.claimedAt || row.createdAt),
    at: toTimestamp(row.at || row.createdAt),
    createdAt: toTimestamp(row.createdAt),
  };
}

export async function getWheelState(wheelId: string): Promise<{ prizeStocks: Record<string, number> | null; spinCount?: number; lastSpinAt?: string | null }> {
  return dbFetch("wheel-state", { wheelId });
}

export async function getMyWheelSpins(limit = 200): Promise<Row[]> {
  const res = await dbFetch<{ spins: Row[] }>("my-wheel-spins", { limit });
  return (res.spins ?? []).map(toWheelDoc);
}

/** All wheel claims (staff), newest first. */
export async function adminGetWheelClaims(limit = 2000): Promise<Row[]> {
  const { claims } = await adminGetWheelHistory({ limit });
  return claims.map(toWheelDoc);
}

// ── Attempts & activity ───────────────────────────────────────────────────────

export async function lookupAttempt(id: string): Promise<{ topups: Row[]; ledger: Row[]; attempts: Row[] }> {
  const res = await dbFetch<{ topups: Row[]; ledger: Row[]; attempts: Row[] }>("attempt-lookup", { id });
  return {
    topups: (res.topups ?? []).map(toTopUpDoc),
    ledger: (res.ledger ?? []).map((r) => { const row = camelRow<Row>(r); return { ...row, meta: parseMeta(row.meta), createdAt: toTimestamp(row.createdAt) }; }),
    attempts: (res.attempts ?? []).map((r) => { const row = camelRow<Row>(r); return { ...parseMeta(row.data), ...row, createdAt: toTimestamp(row.createdAt) }; }),
  };
}

/** Activity log rows with a Firestore-style `timestamp`. */
export async function adminGetActivityLogRows(limit = 500): Promise<Row[]> {
  const { logs } = await adminGetActivityLogs({ limit });
  return logs.map((l) => ({ ...l, timestamp: toTimestamp(l.createdAt) }));
}

/** keep = 0 deletes every activity log; otherwise keeps the newest `keep`. */
export async function adminTrimActivityLogs(keep: number): Promise<number> {
  const res = await dbFetch<{ deleted: number }>("admin-trim-activity-logs", { keep });
  return Number(res.deleted || 0);
}

// ── Product reviews ───────────────────────────────────────────────────────────

export async function getProductReviews(productId: string): Promise<{ reviews: Row[]; hasReviewed: boolean; hasPurchased: boolean }> {
  const res = await dbFetch<{ reviews: Row[]; hasReviewed: boolean; hasPurchased: boolean }>("product-reviews", { productId });
  return {
    reviews: camelRows(res.reviews).map((r) => ({ ...r, createdAt: toTimestamp(r.createdAt) })),
    hasReviewed: !!res.hasReviewed,
    hasPurchased: !!res.hasPurchased,
  };
}

export async function addReview(productId: string, rating: number, comment: string): Promise<void> {
  await dbFetch("add-review", { productId, rating, comment });
}

export async function deleteReview(id: string): Promise<void> {
  await dbFetch("delete-review", { id });
}

export async function getProductRatings(productIds: string[]): Promise<Record<string, { avg: number; count: number }>> {
  const res = await dbFetch<{ ratings: Record<string, { avg: number; count: number }> }>("product-ratings", { productIds });
  return res.ratings ?? {};
}

// ── Settings (partial) & private settings ─────────────────────────────────────

/** Deep-merge a partial object into the public site settings (admin). */
export async function patchSettings(patch: Row): Promise<void> {
  await dbFetch("patch-settings", { patch });
}

export async function getPrivateSettings(id: "webhooks" | "autoBackup"): Promise<Row> {
  const res = await dbFetch<{ data: Row }>("get-private-settings", { id });
  return res.data ?? {};
}

export async function mergePrivateSettings(id: "webhooks" | "autoBackup", data: Row): Promise<Row> {
  const res = await dbFetch<{ data: Row }>("merge-private-settings", { id, data });
  return res.data ?? {};
}

// ── Owner maintenance ─────────────────────────────────────────────────────────

export async function ownerFinanceCleanup(
  table: "topup" | "wallet",
  ids: string[],
  reverseWallet: boolean,
): Promise<{ deleted: number; reversed: number }> {
  return dbFetch("owner-finance-cleanup", { table, ids, reverseWallet });
}

export async function ownerDataReset(category: string, range?: { from: string; to: string }): Promise<number> {
  const res = await dbFetch<{ count: number }>("owner-data-reset", { category, ...(range || {}) });
  return Number(res.count || 0);
}

/** Raw D1 rows for one backup collection (users exclude password hashes). */
export async function ownerBackupExport(collection: string): Promise<Row[]> {
  const res = await dbFetch<{ rows: Row[] }>("owner-backup-export", { collection });
  return res.rows ?? [];
}

/** Upsert backup rows in chunks; returns rows written. */
export async function ownerBackupImport(collection: string, rows: Row[]): Promise<number> {
  let written = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const res = await dbFetch<{ written: number }>("owner-backup-import", { collection, rows: rows.slice(i, i + 200) });
    written += Number(res.written || 0);
  }
  return written;
}

// ── Settings backup (owner) ───────────────────────────────────────────────────

type SettingsSections = Record<string, Row>;

/** Raw settings rows per backup section; provider API keys only when asked for. */
export async function ownerSettingsSnapshot(includeSecrets = false): Promise<{ sections: SettingsSections; restorePointAt: string | null }> {
  const res = await dbFetch<{ success: boolean; sections: SettingsSections; restorePointAt: string | null }>("owner-settings-snapshot", { includeSecrets });
  if (!res.success) throw new Error("snapshot failed");
  return { sections: res.sections ?? {}, restorePointAt: res.restorePointAt ?? null };
}

/** Write full section objects atomically; the previous values become the restore point. */
export async function ownerSettingsRestore(sections: SettingsSections): Promise<{ restorePointAt: string | null }> {
  const res = await dbFetch<{ success: boolean; restorePointAt: string | null }>("owner-settings-restore", { sections });
  if (!res.success) throw new Error("restore failed");
  return { restorePointAt: res.restorePointAt ?? null };
}

/** Put back what the last restore overwrote. */
export async function ownerSettingsUndoRestore(): Promise<void> {
  const res = await dbFetch<{ success: boolean }>("owner-settings-undo-restore", {});
  if (!res.success) throw new Error("undo failed");
}

// ── Promotions (admin reports) ────────────────────────────────────────────────

export interface PromoUsageStat { count: number; amount: number; users: number; last: string | null }
export type PromoKind = "coupon" | "giftcode";

/** Redemptions per coupon / gift code id since migration 0009 (add each promo's legacy usedCount). */
export async function adminPromoUsage(): Promise<Record<PromoKind, Record<string, PromoUsageStat>>> {
  const res = await dbFetch<{ coupon: Record<string, PromoUsageStat>; giftcode: Record<string, PromoUsageStat> }>("admin-promo-usage", {});
  return { coupon: res.coupon ?? {}, giftcode: res.giftcode ?? {} };
}

export interface PromoRedemption {
  id: string; kind: PromoKind; promoId: string; code: string; userId: string; userEmail: string | null; userName: string | null;
  orderId: string | null; amount: number; createdAt: string;
}

export async function adminPromoRedemptions(opts: { kind?: PromoKind; promoId?: string; search?: string; page?: number; limit?: number } = {}): Promise<{ rows: PromoRedemption[]; total: number }> {
  const res = await dbFetch<{ rows: Row[]; total: number }>("admin-promo-redemptions", opts);
  return { rows: camelRows<PromoRedemption>(res.rows).map((r) => ({ ...r, amount: Number(r.amount) || 0 })), total: Number(res.total) || 0 };
}

export interface SpenderRow { uid: string; spent: number; orders: number; last: string | null; email: string | null; displayName: string | null; role: string | null }

/** Lifetime purchase spend per buyer — the VIP tier input. */
export async function adminVipSummary(): Promise<{ users: SpenderRow[]; totalUsers: number }> {
  const res = await dbFetch<{ users: Row[]; totalUsers: number }>("admin-vip-summary", {});
  return {
    users: camelRows<SpenderRow>(res.users).map((u) => ({ ...u, spent: Number(u.spent) || 0, orders: Number(u.orders) || 0 })),
    totalUsers: Number(res.totalUsers) || 0,
  };
}

/** referrals = friends who signed up with the code; qualified = those who made their first purchase (paid). */
export interface ReferrerRow { uid: string; referrals: number; qualified: number; earned: number; last: string | null; email: string | null; displayName: string | null }
export interface ReferralRewardRow {
  id: string; referrerId: string; refereeId: string;
  /** Referrer's reward; refereeAmount = the friend's first-purchase bonus. */
  amount: number; refereeAmount: number;
  /** "referral" (one friend) or "tier_bonus"; legacy rows: "credit". */
  type: string;
  status: "pending" | "paid" | "void" | string;
  paidAt: string | null; createdAt: string;
  referrerEmail: string | null; referrerName: string | null; refereeEmail: string | null; refereeName: string | null;
}
export interface ReferralTotals { referred: number; qualified: number; pending: number; referrers: number; paid: number }

export async function adminReferralSummary(): Promise<{ top: ReferrerRow[]; recent: ReferralRewardRow[]; totals: ReferralTotals }> {
  const res = await dbFetch<{ top: Row[]; recent: Row[]; totals: Partial<ReferralTotals> }>("admin-referral-summary", {});
  const n = (v: unknown) => Number(v) || 0;
  return {
    top: camelRows<ReferrerRow>(res.top).map((r) => ({ ...r, referrals: n(r.referrals), qualified: n(r.qualified), earned: n(r.earned) })),
    recent: camelRows<ReferralRewardRow>(res.recent).map((r) => ({ ...r, amount: n(r.amount), refereeAmount: n(r.refereeAmount) })),
    totals: { referred: n(res.totals?.referred), qualified: n(res.totals?.qualified), pending: n(res.totals?.pending), referrers: n(res.totals?.referrers), paid: n(res.totals?.paid) },
  };
}

// ── Admin overview & user detail ──────────────────────────────────────────────

export interface AdminOverview {
  days: string[];
  series: { sales: number[]; orders: number[]; cost: number[]; net: number[]; keysSold: number[]; activeUsers: number[]; signups: number[]; topups: number[] };
  stock: { available: number; sold: number; outOfStock: number; low: number; sellable: number };
  totals: { users: number; banned: number; pendingTopups: number; walletBalance: number; activeUsers7d: number };
  health: { d1: { ok: boolean; latencyMs: number }; cache: { memHits: number; edgeHits: number; misses: number; since: number; entries: number }; serverTime: string };
  activity: { id: string; action: string; target: string | null; details: string; createdAt: string; userId: string | null; userEmail: string | null; userName: string | null; userRole: string | null }[];
}

/** Daily series for the last `days` Bangkok days (oldest first), stock, totals, health and recent activity. */
export async function adminOverview(days = 14): Promise<AdminOverview> {
  const res = await dbFetch<AdminOverview & { activity: Row[] }>("admin-overview", { days });
  return { ...res, activity: camelRows(res.activity) as AdminOverview["activity"] };
}

export interface AdminUserDetail {
  user: Row & { uid: string; email: string; displayName?: string; role: string; banned?: number | boolean; bannedReason?: string | null; createdAt?: string; balance: number; totalTopUp: number; lastTopUp: string | null };
  stats: { spent: number; keys: number; referrals: number };
  claims: { id: string; productName: string; durationLabel: string; keyValue: string; price: number; purchaseType: string | null; status: string | null; createdAt: string }[];
  topups: { id: string; status: string; type: string; method: string | null; amount: number; creditAmount: number; refId: string | null; reviewStatus: string | null; createdAt: string }[];
  ledger: { id: string; type: string; amount: number; balanceAfter: number; description: string; createdAt: string }[];
}

export async function adminUserDetail(uid: string): Promise<AdminUserDetail> {
  const res = await dbFetch<{ user: Row; stats: AdminUserDetail["stats"]; claims: Row[]; topups: Row[]; ledger: Row[] }>("admin-user-detail", { uid });
  return {
    user: camelRow(res.user) as AdminUserDetail["user"],
    stats: res.stats,
    claims: camelRows(res.claims) as AdminUserDetail["claims"],
    topups: camelRows(res.topups) as AdminUserDetail["topups"],
    ledger: camelRows(res.ledger) as AdminUserDetail["ledger"],
  };
}

export interface ExistingKey { key: string; productId: string; durationId: string; claimed: boolean }

/** Upload pre-check: which keys already exist in inventory (max 5,000 per call). */
export async function adminCheckKeys(keys: string[]): Promise<{ checked: number; existing: ExistingKey[] }> {
  const res = await dbFetch<{ checked: number; existing: ExistingKey[] }>("admin-check-keys", { keys });
  return { checked: Number(res.checked) || 0, existing: res.existing ?? [] };
}

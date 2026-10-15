// topup-qr: create / status / webhook for QR-based PromptPay top-ups
// Providers: plernpay, rdcw, promptpay (pure fallback - generates QR locally)
import { verifyJwtRequest, getCallerRole, corsHeaders } from "./_shared/jwtAuth.ts";
import { creditWallet } from "./_shared/wallet.ts";
import { getDoc, setDoc, patchDoc } from "./_shared/d1.ts";
import { loadStoredProviderConfig, saveStoredProviderConfig, type ProviderCreds } from "./_shared/providerConfig.ts";

const cleanEnv = (value: string | undefined | null) => {
  const v = (value || '').trim();
  return !v || v === 'PLACEHOLDER_VALUE_TO_BE_REPLACED' ? '' : v;
};

// Provider credentials live in D1 secure_config (was Supabase Postgres).
const loadConfigFromPg = loadStoredProviderConfig;
const saveConfigToPg = saveStoredProviderConfig;

const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
const err = (message: string, code = 'ERROR') => ok({ success: false, error: { code, message } });

// ─────────── Pure PromptPay TLV QR generator (fallback) ───────────
function ppTLV(id: string, value: string) {
  const len = value.length.toString().padStart(2, '0');
  return id + len + value;
}
function ppCRC16(payload: string): string {
  let crc = 0xFFFF;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
function generatePromptPayQR(target: string, amount: number): string {
  const id = target.replace(/\D/g, '');
  let proxyType: string, proxyValue: string;
  if (id.length === 13) { proxyType = '02'; proxyValue = id; } // citizen ID
  else if (id.length === 10) { proxyType = '01'; proxyValue = '0066' + id.slice(1); } // phone
  else if (id.length >= 15) { proxyType = '03'; proxyValue = id; } // e-wallet
  else { proxyType = '01'; proxyValue = id; }
  const merchantInfo = ppTLV('00', 'A000000677010111') + ppTLV(proxyType, proxyValue);
  const amt = amount.toFixed(2);
  const payload =
    ppTLV('00', '01') +
    ppTLV('01', '12') + // dynamic QR
    ppTLV('29', merchantInfo) +
    ppTLV('53', '764') +
    ppTLV('54', amt) +
    ppTLV('58', 'TH') +
    '6304';
  return payload + ppCRC16(payload);
}

// ─────────── Provider Config (D1 secure_config, env fallback) ───────────
let cachedConfig: { value: ProviderCreds; exp: number } | null = null;
async function getProviderConfig(): Promise<ProviderCreds> {
  if (cachedConfig && Date.now() < cachedConfig.exp) return cachedConfig.value;
  const fromDb = await loadConfigFromPg();
  const merged: ProviderCreds = {
    thunder: { apiKey: fromDb.thunder?.apiKey || Deno.env.get('THUNDER_API_KEY') || '', enabled: fromDb.thunder?.enabled ?? true },
    rdcw: { clientId: fromDb.rdcw?.clientId || Deno.env.get('RDCW_CLIENT_ID') || '', clientSecret: fromDb.rdcw?.clientSecret || Deno.env.get('RDCW_CLIENT_SECRET') || '', enabled: fromDb.rdcw?.enabled ?? true },
    slip2go: { apiKey: fromDb.slip2go?.apiKey || Deno.env.get('SLIP2GO_API_KEY') || '', enabled: fromDb.slip2go?.enabled ?? true },
    plernpay: { clientId: fromDb.plernpay?.clientId || Deno.env.get('PLERNPAY_CLIENT_ID') || '', clientSecret: fromDb.plernpay?.clientSecret || Deno.env.get('PLERNPAY_CLIENT_SECRET') || '', enabled: fromDb.plernpay?.enabled ?? true },
    truewallet: { apiUrl: fromDb.truewallet?.apiUrl || 'https://apiparkxd.pro/api/topup', enabled: fromDb.truewallet?.enabled ?? true },
  };
  cachedConfig = { value: merged, exp: Date.now() + 30_000 };
  return merged;
}

// ─────────── Provider Adapters ───────────
type CreateInput = { provider: string; amount: number; userId: string; promptpayTarget?: string };
type CreateOutput = { reference: string; qrPayload: string; expiresAt: string; providerRef?: string };

async function createPlernPay(input: CreateInput): Promise<CreateOutput> {
  const cfg = await getProviderConfig();
  const id = cfg.plernpay?.clientId;
  const sec = cfg.plernpay?.clientSecret;
  if (!id || !sec) throw new Error('PlernPay credentials ไม่ได้ตั้งค่า — ไปที่ Admin → Top-Up → API Providers');
  const memo = `user:${input.userId}`.slice(0, 255);
  const res = await fetch('https://api.plernpay.com/v1/topup/create', {
    method: 'POST',
    headers: {
      'X-Client-ID': id,
      'X-Client-Secret': sec,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ amount: input.amount, memo }),
  });
  const data = await res.json().catch(() => ({}));
  const qrCode = data.qr_code || data.qrCode || data.payload || data.qrPayload;
  const ref = data.ref || data.reference;
  if (!res.ok || !qrCode || !ref) {
    const errMsg = data.error || data.message || `HTTP ${res.status}`;
    throw new Error(`PlernPay error: ${errMsg}${data.code ? ` (code ${data.code})` : ''}`);
  }
  return {
    reference: ref,
    qrPayload: qrCode,
    expiresAt: data.expires_at || data.expireAt || data.expiresAt || new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    providerRef: ref,
  };
}

async function createRDCW(input: CreateInput): Promise<CreateOutput> {
  const cfg = await getProviderConfig();
  if (!cfg.rdcw?.clientId || !cfg.rdcw?.clientSecret) throw new Error('RDCW credentials ไม่ได้ตั้งค่า');
  if (!input.promptpayTarget) throw new Error('RDCW QR mode ต้องการ PromptPay target');
  const reference = `RD${Date.now()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  return { reference, qrPayload: generatePromptPayQR(input.promptpayTarget, input.amount), expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString() };
}

async function createPromptPay(input: CreateInput): Promise<CreateOutput> {
  if (!input.promptpayTarget) throw new Error('PromptPay mode ต้องการ promptpayTarget (เลขบัญชี/เบอร์โทร)');
  const reference = `QR${Date.now()}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  return { reference, qrPayload: generatePromptPayQR(input.promptpayTarget, input.amount), expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString() };
}

// In-memory cache of PlernPay status per ref to avoid hitting their 30 req/min limit.
// Multiple polls within STATUS_CACHE_TTL_MS return the cached value instead of calling PlernPay.
const STATUS_CACHE_TTL_MS = 5000;
const plernpayStatusCache = new Map<string, { value: 'pending' | 'paid' | 'expired' | 'failed'; exp: number }>();

async function statusPlernPay(providerRef: string | undefined): Promise<'pending' | 'paid' | 'expired' | 'failed'> {
  if (!providerRef) return 'pending';
  const cached = plernpayStatusCache.get(providerRef);
  if (cached && Date.now() < cached.exp) return cached.value;
  const cfg = await getProviderConfig();
  const id = cfg.plernpay?.clientId; const sec = cfg.plernpay?.clientSecret;
  if (!id || !sec) return 'pending';
  try {
    const r = await fetch(`https://api.plernpay.com/v1/topup/${encodeURIComponent(providerRef)}`, {
      headers: { 'X-Client-ID': id, 'X-Client-Secret': sec },
    });
    const j = await r.json().catch(() => ({}));
    const s = (j.status || '').toLowerCase();
    let result: 'pending' | 'paid' | 'expired' | 'failed' = 'pending';
    if (s === 'confirmed' || s === 'paid' || s === 'completed' || s === 'success') result = 'paid';
    else if (s === 'expired') result = 'expired';
    else if (s === 'failed' || s === 'cancelled') result = 'failed';
    // Cache terminal statuses for longer (60s) since they don't change.
    const ttl = result === 'pending' ? STATUS_CACHE_TTL_MS : 60_000;
    plernpayStatusCache.set(providerRef, { value: result, exp: Date.now() + ttl });
    return result;
  } catch { return 'pending'; }
}

async function testProvider(provider: string): Promise<{ ok: boolean; message: string }> {
  const cfg = await getProviderConfig();
  try {
    if (provider === 'thunder') {
      const k = cfg.thunder?.apiKey; if (!k) return { ok: false, message: 'ยังไม่ได้กรอก API Key' };
      const r = await fetch('https://api.thunder.in.th/v2/info', { headers: { Authorization: `Bearer ${k}` } });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.success !== false) {
        const used = d.data?.application?.quota?.used ?? '-';
        const max = d.data?.application?.quota?.max ?? '-';
        return { ok: true, message: `เช็กสลิป: ${used} / ${max}` };
      }
      if (r.status === 401 || r.status === 403) return { ok: false, message: 'API Key ไม่ถูกต้อง' };
      return { ok: false, message: d.error?.message || d.message || `HTTP ${r.status}` };
    }
    if (provider === 'rdcw') {
      const id = cfg.rdcw?.clientId; const s = cfg.rdcw?.clientSecret;
      if (!id || !s) return { ok: false, message: 'ยังไม่ได้กรอก Client ID/Secret' };
      const r = await fetch('https://suba.rdcw.co.th/v2/inquiry', { method: 'POST', headers: { Authorization: 'Basic ' + btoa(`${id}:${s}`), 'Content-Type': 'application/json' }, body: JSON.stringify({ payload: 'PING' }) });
      await r.text();
      if (r.status === 401 || r.status === 403) return { ok: false, message: 'Client ID/Secret ไม่ถูกต้อง' };
      return { ok: true, message: `เชื่อมต่อสำเร็จ (HTTP ${r.status})` };
    }
    if (provider === 'slip2go') {
      const k = cfg.slip2go?.apiKey; if (!k) return { ok: false, message: 'ยังไม่ได้กรอก API Key' };
      // Slip2Go ใช้ Authorization: Bearer <API Secret> ตามคู่มือ (https://slip2go.com/guide)
      const r = await fetch('https://connect.slip2go.com/api/verify-slip/qr-code/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${k}` },
        body: JSON.stringify({ payload: { qrCode: 'PING' } }),
      });
      const txt = await r.text();
      let data: any = {}; try { data = JSON.parse(txt); } catch { /* ignore */ }
      const code = String(data?.code || '');
      const msg = String(data?.message || '').trim();
      // 401001 = Token Mismatch (key ผิด), 401002+ = อื่นๆ เช่น IP whitelist
      if (r.status === 401 && code === '401001') return { ok: false, message: 'API Key (Secret) ไม่ถูกต้อง' };
      if (r.status === 401 || r.status === 403) return { ok: false, message: `Slip2Go ${r.status}: ${msg || code || 'Unauthorized'}` };
      // 400 = qrCode ผิด format → แปลว่า auth ผ่านแล้ว ถือว่าเชื่อมต่อสำเร็จ
      if (r.status === 400 || r.ok) return { ok: true, message: `เชื่อมต่อสำเร็จ (HTTP ${r.status})` };
      return { ok: false, message: `Slip2Go ${r.status}: ${msg || code || 'error'}` };
    }
    if (provider === 'plernpay') {
      const id = cfg.plernpay?.clientId; const s = cfg.plernpay?.clientSecret;
      if (!id || !s) return { ok: false, message: 'ยังไม่ได้กรอก Client ID/Secret' };
      // ping by GET on a non-existent ref — expect 404 (auth ok) or 401 (auth fail)
      const r = await fetch('https://api.plernpay.com/v1/topup/PING-AUTH-CHECK', {
        headers: { 'X-Client-ID': id, 'X-Client-Secret': s },
      });
      const d = await r.json().catch(() => ({}));
      if (r.status === 401) return { ok: false, message: `Credentials ไม่ถูกต้อง (${d.error || 'invalid'})` };
      if (r.status === 403) return { ok: false, message: `แอปถูกระงับ: ${d.error || 'inactive'}` };
      return { ok: true, message: `Credentials ใช้งานได้ (HTTP ${r.status})` };
    }
    if (provider === 'truewallet') {
      const url = cfg.truewallet?.apiUrl || 'https://apiparkxd.pro/api/topup';
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ voucher: 'PING', phone: '0000000000' }) });
      const d = await r.json().catch(() => ({}));
      if (r.ok || d.status) return { ok: true, message: `Endpoint ตอบกลับ: ${d.status || 'OK'}` };
      return { ok: false, message: `HTTP ${r.status}` };
    }
    return { ok: false, message: `Unknown provider: ${provider}` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

// ─────────── Owner verification ───────────
// Provider credentials are payment secrets: only an owner role may read or change them.
async function verifyOwner(req: Request): Promise<{ ok: boolean; uid?: string; reason?: string }> {
  try {
    const { uid } = await verifyJwtRequest(req);
    if ((await getCallerRole(uid)) !== 'owner') return { ok: false, reason: 'owner only' };
    return { ok: true, uid };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

// ─────────── ROUTER ───────────
export default async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  try {
    const url = new URL(req.url);
    const action = url.searchParams.get('action') || (req.method === 'POST' ? (await req.clone().json().catch(() => ({}))).action : null) || 'create';

    // ── WEBHOOK (no auth required, providers call this) ──
    if (action === 'webhook') {
      const body = await req.json().catch(() => ({}));
      const reference = body.reference || body.userRef || body.merchantRef;
      if (!reference) return err('reference missing', 'BAD_REQUEST');
      const session = await getDoc('qr_top_up_sessions', reference);
      if (!session) return err('session not found', 'NOT_FOUND');
      // Never trust the webhook body (anyone can POST here). Treat it only as
      // a hint and ask the provider for the real status.
      if (session.status !== 'pending' || session.provider !== 'plernpay' || !session.provider_ref) return ok({ ok: true });
      const live = await statusPlernPay(String(session.provider_ref));
      if (live !== 'pending') {
        await patchDoc('qr_top_up_sessions', reference, { status: live, paid_at: live === 'paid' ? new Date().toISOString() : null });
      }
      console.log(`[topup-qr] webhook ${reference} -> verified ${live}`);
      return ok({ ok: true });
    }

    // ── CREATE ──
    if (action === 'create') {
      const body = await req.json();
      const { provider = 'promptpay', amount, promptpayTarget } = body;

      let userId: string;
      try {
        const verified = await verifyJwtRequest(req);
        userId = verified.uid;
      } catch (e) {
        return err(`unauthorized: ${e instanceof Error ? e.message : String(e)}`, 'UNAUTHORIZED');
      }

      if (!amount || amount <= 0) return err('amount ต้องมากกว่า 0', 'BAD_AMOUNT');

      let result: CreateOutput;
      const p = String(provider).toLowerCase();
      if (p === 'plernpay') result = await createPlernPay({ provider: p, amount, userId, promptpayTarget });
      else if (p === 'rdcw') result = await createRDCW({ provider: p, amount, userId, promptpayTarget });
      else result = await createPromptPay({ provider: 'promptpay', amount, userId, promptpayTarget });

      await setDoc('qr_top_up_sessions', result.reference, {
        id: result.reference,
        user_id: userId,
        amount,
        provider: p,
        status: 'pending',
        qr_payload: result.qrPayload,
        provider_ref: result.providerRef || '',
        expires_at: result.expiresAt,
        credited: 0,
      });
      return ok({ success: true, ...result, provider: p });
    }

    // ── STATUS (poll) ──
    if (action === 'status') {
      const body = await req.json();
      const reference = body.reference;
      if (!reference) return err('reference required', 'BAD_REQUEST');
      const session = await getDoc('qr_top_up_sessions', reference);
      if (!session) return err('session not found', 'NOT_FOUND');

      // Local expiry check FIRST — avoid calling PlernPay for already-expired QR
      if (session.status === 'pending' && session.expires_at && new Date(String(session.expires_at)).getTime() < Date.now()) {
        await patchDoc('qr_top_up_sessions', reference, { status: 'expired' });
        session.status = 'expired';
      }
      // If still pending and provider supports polling, refresh from upstream
      if (session.status === 'pending' && session.provider === 'plernpay' && session.provider_ref) {
        const live = await statusPlernPay(String(session.provider_ref));
        if (live !== 'pending') {
          await patchDoc('qr_top_up_sessions', reference, { status: live, paid_at: live === 'paid' ? new Date().toISOString() : null });
          session.status = live;
        }
      }
      return ok({ success: true, status: session.status, amount: session.amount, credited: session.credited, reference });
    }

    // ── MARK CREDITED (called by client after wallet credited) ──
    if (action === 'mark_credited') {
      const body = await req.json();
      const reference = body.reference;
      if (!reference) return err('reference required', 'BAD_REQUEST');

      let callerUid: string;
      try {
        const verified = await verifyJwtRequest(req);
        callerUid = verified.uid;
      } catch (e) {
        return err(`unauthorized: ${e instanceof Error ? e.message : String(e)}`, 'UNAUTHORIZED');
      }

      const session = await getDoc('qr_top_up_sessions', reference);
      if (!session) return err('session not found', 'NOT_FOUND');
      if (session.user_id !== callerUid) return err('session does not belong to caller', 'FORBIDDEN');
      if (session.credited) return ok({ success: true, alreadyCredited: true });
      if (session.status !== 'paid') return err('session ยังไม่ paid', 'NOT_PAID');
      // Re-confirm with the provider before money moves (the status may have
      // been set by the old unauthenticated webhook).
      if (session.provider !== 'plernpay' || (await statusPlernPay(String(session.provider_ref))) !== 'paid') {
        return err('ยืนยันการชำระเงินกับผู้ให้บริการไม่ได้', 'NOT_VERIFIED');
      }
      const amount = Number(session.amount) || 0;
      const credited = await creditWallet({
        uid: callerUid, amount, type: 'topup_qr', method: 'qr',
        refId: `qr_${reference}`, description: `เติมเงิน QR (Ref: ${reference})`,
        meta: { reference, provider: session.provider },
        history: { provider: session.provider },
      });
      if (!credited.ok && credited.code !== 'DUPLICATE_REF') return err('เติมเงินไม่สำเร็จ กรุณาลองใหม่', credited.code);
      await patchDoc('qr_top_up_sessions', reference, { credited: 1, credited_at: new Date().toISOString() });
      if (!credited.ok) return ok({ success: true, alreadyCredited: true });
      return ok({ success: true, amount, balanceAfter: credited.balanceAfter });
    }

    if (action === 'test_provider') {
      const body = await req.json().catch(() => ({}));
      const v = await verifyOwner(req);
      if (!v.ok) return err(`unauthorized: ${v.reason}`, 'UNAUTHORIZED');
      cachedConfig = null; // force re-fetch latest creds
      const result = await testProvider(String(body.provider || '').toLowerCase());
      return ok({ success: result.ok, ...result });
    }

    if (action === 'has_owner') {
      const v = await verifyOwner(req);
      if (!v.ok) return err(`unauthorized: ${v.reason}`, 'UNAUTHORIZED');
      return ok({ success: true, hasOwner: true, count: 1, latestClaimedAt: null, latestUid: v.uid, owners: [{ uid: v.uid }] });
    }

    if (action === 'claim_owner') {
      // Self-claiming is disabled. Owner role is assigned via D1 user record.
      return err('ปิดการใช้งานแล้ว สิทธิ์เจ้าของมาจาก role ใน D1', 'GONE');
    }

    if (action === 'load_config') {
      const v = await verifyOwner(req);
      if (!v.ok) return err(`unauthorized: ${v.reason}`, 'UNAUTHORIZED');
      const stored = (await loadConfigFromPg()) as any;
      const env = Deno.env.toObject();
      const pick = (a: string, b: string) => (a && String(a).trim() ? a : (b || ''));
      const merged = {
        thunder: {
          apiKey: pick(stored?.thunder?.apiKey, env.THUNDER_API_KEY),
          enabled: stored?.thunder?.enabled ?? true,
        },
        rdcw: {
          clientId: pick(stored?.rdcw?.clientId, env.RDCW_CLIENT_ID),
          clientSecret: pick(stored?.rdcw?.clientSecret, env.RDCW_CLIENT_SECRET),
          enabled: stored?.rdcw?.enabled ?? false,
        },
        slip2go: {
          apiKey: pick(stored?.slip2go?.apiKey, env.SLIP2GO_API_KEY),
          enabled: stored?.slip2go?.enabled ?? false,
        },
        plernpay: {
          clientId: pick(stored?.plernpay?.clientId, env.PLERNPAY_CLIENT_ID),
          clientSecret: pick(stored?.plernpay?.clientSecret, env.PLERNPAY_CLIENT_SECRET),
          enabled: stored?.plernpay?.enabled ?? false,
        },
        truewallet: {
          apiUrl: pick(stored?.truewallet?.apiUrl, env.TRUEWALLET_API_URL || 'https://apiparkxd.pro/api/topup'),
          enabled: stored?.truewallet?.enabled ?? true,
        },
      };
      return ok({ success: true, config: merged });
    }

    if (action === 'save_config') {
      const body = await req.json().catch(() => ({}));
      const v = await verifyOwner(req);
      if (!v.ok) return err(`unauthorized: ${v.reason}`, 'UNAUTHORIZED');
      if (!body.config || typeof body.config !== 'object') return err('config required', 'BAD_REQUEST');
      await saveConfigToPg(body.config, v.uid!);
      cachedConfig = null;
      return ok({ success: true });
    }

    if (action === 'invalidate_cache') {
      cachedConfig = null;
      return ok({ success: true });
    }

    return err(`Unknown action: ${action}`, 'BAD_ACTION');
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('topup-qr error:', msg);
    return err(msg, 'INTERNAL_ERROR');
  }
}

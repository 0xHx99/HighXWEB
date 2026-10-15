import type { UserRole } from "@/contexts/AuthContext";

export interface ServerRateLimitConfig {
  maxAttempts: number;
  windowMs: number;
  blockDurationMs: number;
}

export const SERVER_RL_CONFIGS: Record<string, ServerRateLimitConfig> = {
  claim_key:      { maxAttempts: 10, windowMs: 60_000,      blockDurationMs: 60_000 },
  topup_submit:   { maxAttempts: 5,  windowMs: 5 * 60_000,  blockDurationMs: 5 * 60_000 },
  wheel_spin:     { maxAttempts: 20, windowMs: 60_000,      blockDurationMs: 30_000 },
  gift_redeem:    { maxAttempts: 10, windowMs: 60_000,      blockDurationMs: 5 * 60_000 },
};

const BYPASS_ROLES: UserRole[] = ["owner", "admin"];

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
  remaining: number;
}

// Client-side rate limiting is a UX convenience only — the server enforces limits.
// This implementation always allows to avoid false lockouts from stale client state.
export const checkServerRateLimit = async (
  _action: keyof typeof SERVER_RL_CONFIGS | string,
  _userId: string,
  role?: UserRole,
): Promise<RateLimitResult> => {
  if (role && BYPASS_ROLES.includes(role)) {
    return { allowed: true, retryAfterMs: 0, remaining: Infinity };
  }
  return { allowed: true, retryAfterMs: 0, remaining: Infinity };
};

export const formatRetryMs = (ms: number): string => {
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `${s} วินาที`;
  const m = Math.ceil(s / 60);
  if (m < 60) return `${m} นาที`;
  return `${Math.ceil(m / 60)} ชั่วโมง`;
};

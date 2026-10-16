import { apiErrorMessage, fromEnvelope } from "@/lib/api";

const API_BASE = (import.meta.env.VITE_API_BASE || "/api").replace(/\/+$/, "");

export interface AuthUser {
  uid: string;
  email: string;
  displayName: string;
  role: string;
  emailVerified: boolean;
  banned?: boolean;
  bannedReason?: string;
  googleLinked?: boolean;
  hasPassword?: boolean;
  acceptedTermsVersion?: number;
  acceptedPrivacyVersion?: number;
  referredBy?: string | null;
}

async function authPost<T>(action: string, body?: unknown, token?: string): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}/auth?action=${action}`, {
    method: "POST",
    headers,
    credentials: "include",
    body: JSON.stringify(body ?? {}),
  });
  const data = fromEnvelope(await res.json().catch(() => ({})));
  if (!data?.success) throw new Error(apiErrorMessage(data, `auth/${action} failed`));
  return data as T;
}

export async function loginWithEmail(
  email: string,
  password: string,
): Promise<{ user: AuthUser; accessToken: string }> {
  return authPost("login", { email, password });
}

export async function registerWithEmail(
  email: string,
  password: string,
  displayName: string,
): Promise<{ user: AuthUser; accessToken: string }> {
  return authPost("register", { email, password, displayName });
}

export async function logoutUser(accessToken: string): Promise<void> {
  await authPost("logout", {}, accessToken).catch(() => {});
}

export async function refreshAccessToken(): Promise<{ user: AuthUser; accessToken: string } | null> {
  try {
    return await authPost<{ user: AuthUser; accessToken: string }>("refresh");
  } catch {
    return null;
  }
}

export async function getMe(accessToken: string): Promise<AuthUser | null> {
  try {
    const res = await authPost<{ user: AuthUser }>("me", {}, accessToken);
    return res.user;
  } catch {
    return null;
  }
}

export async function loginWithGoogle(
  googleIdToken: string,
): Promise<{ user: AuthUser; accessToken: string }> {
  return authPost("google-callback", { idToken: googleIdToken });
}

export async function forgotPassword(email: string): Promise<void> {
  await authPost("forgot-password", { email });
}

export async function resetPassword(token: string, password: string): Promise<void> {
  await authPost("reset-password", { token, password });
}

export async function verifyEmail(token: string): Promise<void> {
  await authPost("verify-email", { token });
}

export async function updateUserProfile(
  accessToken: string,
  displayName: string,
): Promise<AuthUser> {
  const res = await authPost<{ user: AuthUser }>("update-profile", { displayName }, accessToken);
  return res.user;
}

export async function changePassword(
  currentPassword: string,
  newPassword: string,
  accessToken: string,
): Promise<void> {
  await authPost("change-password", { currentPassword, newPassword }, accessToken);
}

export async function impersonateUser(
  accessToken: string,
  uid: string,
): Promise<{ user: AuthUser; accessToken: string }> {
  return authPost("impersonate", { uid }, accessToken);
}

export async function adminSetRole(
  accessToken: string,
  uid: string,
  role: string,
): Promise<void> {
  await authPost("admin-set-role", { uid, role }, accessToken);
}

export function decodeToken(token: string): { uid: string; email: string; role: string; exp: number } | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (!payload?.uid || !payload?.exp) return null;
    return { uid: payload.uid, email: payload.email || "", role: payload.role || "user", exp: payload.exp };
  } catch {
    return null;
  }
}

export function isTokenExpired(token: string): boolean {
  const p = decodeToken(token);
  if (!p) return true;
  return p.exp < Math.floor(Date.now() / 1000) + 60;
}

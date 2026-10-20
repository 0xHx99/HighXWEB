import React, { createContext, useContext, useEffect, useState, useRef, useCallback } from "react";
import {
  loginWithEmail,
  registerWithEmail,
  logoutUser,
  refreshAccessToken,
  loginWithGoogle,
  impersonateUser,
  sendVerificationEmail,
  requestEmailLink,
  loginWithEmailLink,
  verifyEmailToken,
  fetchCurrentUser,
  resetPassword as resetPasswordWithToken,
  type AuthUser,
} from "@/lib/auth";
import { getUserBanStatus, getSettings } from "@/lib/db";
import { setAccessToken } from "@/lib/api";
import { logActivity } from "@/lib/activityLogger";
import { sendWebhook, getClientInfo, parseUserAgent } from "@/lib/webhookSender";
import { loginEmbed, signupEmbed, maskEmail, maskIp, isPiiMaskingEnabled } from "@/lib/webhookTemplates";
import { logError } from "@/lib/errorLogger";
import { AlertTriangle, Ban } from "lucide-react";

export type UserRole = "owner" | "admin" | "moderator" | "reseller" | "hightxcrew" | "vip" | "user";

export const ROLE_HIERARCHY: UserRole[] = ["owner", "admin", "moderator", "reseller", "hightxcrew", "vip", "user"];

export const ROLE_LABELS: Record<UserRole, string> = {
  owner: "👑 Owner",
  admin: "🛡️ Admin",
  moderator: "⚔️ Moderator",
  reseller: "💎 Reseller",
  hightxcrew: "🔥 HightXCrew",
  vip: "⭐ VIP",
  user: "👤 Member",
};

export const ROLE_COLORS: Record<UserRole, string> = {
  owner: "from-yellow-400 to-amber-600",
  admin: "from-red-400 to-rose-600",
  moderator: "from-blue-400 to-indigo-600",
  reseller: "from-emerald-400 to-teal-600",
  hightxcrew: "from-orange-400 to-red-500",
  vip: "from-purple-400 to-violet-600",
  user: "from-gray-400 to-slate-500",
};

export const ROLE_BADGE_STYLES: Record<UserRole, string> = {
  owner: "bg-gradient-to-r from-yellow-500/20 to-amber-500/20 text-yellow-400 border-yellow-500/30",
  admin: "bg-gradient-to-r from-red-500/20 to-rose-500/20 text-red-400 border-red-500/30",
  moderator: "bg-gradient-to-r from-blue-500/20 to-indigo-500/20 text-blue-400 border-blue-500/30",
  reseller: "bg-gradient-to-r from-emerald-500/20 to-teal-500/20 text-emerald-400 border-emerald-500/30",
  hightxcrew: "bg-gradient-to-r from-orange-500/20 to-red-500/20 text-orange-400 border-orange-500/30",
  vip: "bg-gradient-to-r from-purple-500/20 to-violet-500/20 text-purple-400 border-violet-500/30",
  user: "bg-muted/30 text-muted-foreground border-border/30",
};

export interface UserProfile {
  uid: string;
  email: string;
  displayName?: string;
  role: UserRole;
  banned?: boolean;
  bannedReason?: string;
  bannedAt?: string;
  acceptedTermsVersion?: number;
  acceptedPrivacyVersion?: number;
  referredBy?: string | null;
}

const normalizeUserRole = (role: unknown): UserRole => {
  const v = typeof role === "string" ? role.toLowerCase().trim() : "";
  return ROLE_HIERARCHY.includes(v as UserRole) ? (v as UserRole) : "user";
};

const authUserToProfile = (u: AuthUser): UserProfile => ({
  uid: u.uid,
  email: u.email,
  displayName: u.displayName || u.email.split("@")[0],
  role: normalizeUserRole(u.role),
  banned: u.banned,
  bannedReason: u.bannedReason,
  acceptedTermsVersion: u.acceptedTermsVersion,
  acceptedPrivacyVersion: u.acceptedPrivacyVersion,
  referredBy: u.referredBy,
});

interface AuthContextType {
  user: AuthUser | null;
  profile: UserProfile | null;
  realProfile: UserProfile | null;
  impersonating: boolean;
  startImpersonation: (uid: string) => Promise<void>;
  stopImpersonation: () => void;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, displayName: string) => Promise<void>;
  logout: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  resendVerification: () => Promise<void>;
  sendEmailLink: (email: string) => Promise<void>;
  /** Links from emails (/login?mode=…&token=…). */
  completeEmailLink: (token: string) => Promise<void>;
  confirmEmail: (token: string) => Promise<void>;
  setNewPassword: (token: string, password: string) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  updateDisplayName: (displayName: string) => Promise<void>;
  hasPermission: (requiredRole: UserRole) => boolean;
  isEmailVerified: boolean;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  profile: null,
  realProfile: null,
  impersonating: false,
  startImpersonation: async () => {},
  stopImpersonation: () => {},
  loading: true,
  login: async () => {},
  register: async () => {},
  logout: async () => {},
  resetPassword: async () => {},
  resendVerification: async () => {},
  sendEmailLink: async () => {},
  completeEmailLink: async () => {},
  confirmEmail: async () => {},
  setNewPassword: async () => {},
  signInWithGoogle: async () => {},
  updateDisplayName: async () => {},
  hasPermission: () => false,
  isEmailVerified: false,
});

export const useAuth = () => useContext(AuthContext);

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (cfg: {
            client_id: string;
            callback: (r: { credential: string }) => void;
            auto_select?: boolean;
          }) => void;
          prompt: (notification?: unknown) => void;
          cancel: () => void;
        };
      };
    };
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [impersonatedUser, setImpersonatedUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [bannedInfo, setBannedInfo] = useState<{ reason: string } | null>(null);
  const accessTokenRef = useRef<string | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const banPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const setToken = useCallback((token: string | null) => {
    accessTokenRef.current = token;
    setAccessToken(token);
  }, []);

  const clearTimers = useCallback(() => {
    if (refreshTimerRef.current) { clearTimeout(refreshTimerRef.current); refreshTimerRef.current = null; }
    if (banPollRef.current) { clearInterval(banPollRef.current); banPollRef.current = null; }
  }, []);

  const scheduleRefresh = useCallback(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(async () => {
      const result = await refreshAccessToken();
      if (result) {
        setToken(result.accessToken);
        setUser(result.user);
        scheduleRefresh();
      } else {
        setToken(null);
        setUser(null);
        clearTimers();
      }
    }, 14 * 60 * 1000);
  }, [setToken, clearTimers]);

  const startBanPolling = useCallback((uid: string) => {
    if (banPollRef.current) clearInterval(banPollRef.current);
    banPollRef.current = setInterval(async () => {
      const token = accessTokenRef.current;
      if (!token) return;
      try {
        const status = await getUserBanStatus(uid, token);
        if (status.banned) {
          setBannedInfo({ reason: status.bannedReason || "ไม่ระบุเหตุผล" });
          setToken(null);
          setUser(null);
          setImpersonatedUser(null);
          clearTimers();
        }
      } catch { /* ignore */ }
    }, 30_000);
  }, [setToken, clearTimers]);

  const applySession = useCallback(
    (authUser: AuthUser, token: string) => {
      setToken(token);
      setUser(authUser);
      scheduleRefresh();
      startBanPolling(authUser.uid);
    },
    [setToken, scheduleRefresh, startBanPolling],
  );

  useEffect(() => {
    (async () => {
      try {
        const result = await refreshAccessToken();
        if (result) {
          applySession(result.user, result.accessToken);
          if (normalizeUserRole(result.user.role) === "owner") {
            const impUid = sessionStorage.getItem("impersonate_uid");
            if (impUid) {
              try {
                const imp = await impersonateUser(result.accessToken, impUid);
                setImpersonatedUser(imp.user);
              } catch { sessionStorage.removeItem("impersonate_uid"); }
            }
          }
        }
      } catch { /* no saved session */ } finally {
        setLoading(false);
      }
    })();
    return clearTimers;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Initialize Google Identity Services
  useEffect(() => {
    const clientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID || "").trim();
    // VITE_* is baked in at build time; a missing or placeholder value would make
    // GSI log "client ID not found" on every page, so skip Google Sign-In instead.
    if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)) {
      if (clientId) console.warn("[auth] VITE_GOOGLE_CLIENT_ID is not a valid OAuth client ID; Google Sign-In disabled");
      return;
    }
    const init = () => {
      window.google?.accounts.id.initialize({
        client_id: clientId,
        callback: async (response) => {
          if (!response.credential) return;
          try {
            const result = await loginWithGoogle(response.credential);
            applySession(result.user, result.accessToken);
            await fireLoginWebhook(result.user, result.accessToken, "Google Sign-In");
          } catch (err) { logError("googleSignIn.callback", err); }
        },
      });
    };
    if (window.google) {
      init();
    } else {
      const iv = setInterval(() => { if (window.google) { clearInterval(iv); init(); } }, 200);
      return () => clearInterval(iv);
    }
  }, [applySession]); // eslint-disable-line react-hooks/exhaustive-deps

  const fireLoginWebhook = async (authUser: AuthUser, token: string, method = "Email/Password") => {
    try {
      let siteSettings: any = {};
      try { siteSettings = await getSettings(token); } catch {}
      const clientInfo = await getClientInfo();
      const mask = isPiiMaskingEnabled(siteSettings);
      const profile = authUserToProfile(authUser);
      await sendWebhook(siteSettings, "login", [loginEmbed({
        userName: profile.displayName || "-",
        email: mask ? maskEmail(profile.email || "-") : (profile.email || "-"),
        role: profile.role || "user",
        method,
        deviceInfo: parseUserAgent(clientInfo.userAgent),
        ip: `\`${mask ? maskIp(clientInfo.ip) : clientInfo.ip}\``,
        brandName: siteSettings.brandName || "System",
      })]);
    } catch (err) { logError("fireLoginWebhook", err); }
  };

  const login = async (email: string, password: string) => {
    const result = await loginWithEmail(email, password);
    applySession(result.user, result.accessToken);
    await fireLoginWebhook(result.user, result.accessToken, "Email/Password");
  };

  const register = async (email: string, password: string, displayName: string) => {
    const result = await registerWithEmail(email, password, displayName);
    applySession(result.user, result.accessToken);
    const profile = authUserToProfile(result.user);
    try { await logActivity(result.user as any, profile, "user_register", `สมัครสมาชิกใหม่: ${displayName}`); } catch (err) { logError("register.logActivity", err); }
    try {
      let siteSettings: any = {};
      try { siteSettings = await getSettings(result.accessToken); } catch {}
      const clientInfo = await getClientInfo();
      const mask = isPiiMaskingEnabled(siteSettings);
      await sendWebhook(siteSettings, "signup", [signupEmbed({
        userName: displayName || "-",
        email: mask ? maskEmail(email || "-") : (email || "-"),
        method: "Email + Password",
        deviceInfo: parseUserAgent(clientInfo.userAgent),
        ip: `\`${mask ? maskIp(clientInfo.ip) : clientInfo.ip}\``,
        timezone: clientInfo.timezone,
        language: clientInfo.language,
        screenSize: clientInfo.screenSize,
        referrer: document.referrer || undefined,
        brandName: siteSettings.brandName || "System",
        fieldsEnabled: siteSettings.signupEmbedFields,
      })]);
    } catch (err) { logError("register.signupWebhook", err); }
  };

  const logout = async () => {
    const token = accessTokenRef.current;
    if (token) await logoutUser(token);
    setToken(null);
    setUser(null);
    setImpersonatedUser(null);
    clearTimers();
    try { sessionStorage.removeItem("impersonate_uid"); } catch {}
  };

  const resetPassword = async (email: string) => {
    const { forgotPassword } = await import("@/lib/auth");
    await forgotPassword(email);
  };

  // These throw with the server's message (mail not configured, cooldown, …)
  // so the login page can show it instead of a false "sent".
  const resendVerification = async () => {
    const token = accessTokenRef.current;
    if (!token) throw new Error("not authenticated");
    await sendVerificationEmail(token);
  };

  const sendEmailLink = async (email: string) => {
    await requestEmailLink(email);
  };

  const completeEmailLink = async (token: string) => {
    const result = await loginWithEmailLink(token);
    applySession(result.user, result.accessToken);
    await fireLoginWebhook(result.user, result.accessToken, "Email Link");
  };

  const confirmEmail = async (token: string) => {
    await verifyEmailToken(token);
    const access = accessTokenRef.current;
    if (access) setUser(await fetchCurrentUser(access));
  };

  const setNewPassword = async (token: string, password: string) => {
    await resetPasswordWithToken(token, password);
  };

  const signInWithGoogle = async () => {
    if (!window.google?.accounts?.id) {
      throw new Error("Google Sign-In not available. Please reload the page.");
    }
    window.google.accounts.id.prompt();
  };

  const updateDisplayName = async (displayName: string) => {
    const token = accessTokenRef.current;
    if (!token) throw new Error("not authenticated");
    const { updateUserProfile } = await import("@/lib/auth");
    setUser(await updateUserProfile(token, displayName));
  };

  const startImpersonation = async (uid: string) => {
    if (normalizeUserRole(user?.role) !== "owner") throw new Error("owner only");
    if (!uid || uid === user?.uid) return;
    const token = accessTokenRef.current;
    if (!token) throw new Error("not authenticated");
    const result = await impersonateUser(token, uid);
    setImpersonatedUser(result.user);
    try { sessionStorage.setItem("impersonate_uid", uid); } catch {}
  };

  const stopImpersonation = () => {
    setImpersonatedUser(null);
    try { sessionStorage.removeItem("impersonate_uid"); } catch {}
  };

  const hasPermission = (requiredRole: UserRole): boolean => {
    const activeUser = impersonatedUser || user;
    if (!activeUser) return false;
    const userRole = normalizeUserRole(activeUser.role);
    const ui = ROLE_HIERARCHY.indexOf(userRole);
    const ri = ROLE_HIERARCHY.indexOf(requiredRole);
    if (ui < 0 || ri < 0) return false;
    return ui <= ri;
  };

  const activeUser = impersonatedUser || user;
  const profile = activeUser ? authUserToProfile(activeUser) : null;
  const realProfile = user ? authUserToProfile(user) : null;
  const isEmailVerified = user?.emailVerified ?? false;

  return (
    <AuthContext.Provider value={{
      user: activeUser,
      profile,
      realProfile,
      impersonating: !!impersonatedUser,
      startImpersonation,
      stopImpersonation,
      loading,
      login,
      register,
      logout,
      resetPassword,
      resendVerification,
      sendEmailLink,
      completeEmailLink,
      confirmEmail,
      setNewPassword,
      signInWithGoogle,
      updateDisplayName,
      hasPermission,
      isEmailVerified,
    }}>
      {children}
      {bannedInfo && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="glass-card !p-6 !rounded-2xl max-w-sm w-full border border-destructive/30 shadow-2xl animate-in fade-in zoom-in-95">
            <div className="flex flex-col items-center text-center">
              <div className="w-14 h-14 rounded-full bg-destructive/15 flex items-center justify-center mb-3 ring-1 ring-destructive/30">
                <Ban size={28} className="text-destructive" />
              </div>
              <h2 className="text-lg font-bold text-foreground">บัญชีของคุณถูกระงับ</h2>
              <p className="text-xs text-muted-foreground mt-1">
                คุณถูกดีดออกจากระบบโดยอัตโนมัติ
              </p>
              <div className="mt-4 w-full p-3 rounded-lg bg-destructive/5 border border-destructive/15 text-left">
                <div className="flex items-start gap-2">
                  <AlertTriangle size={14} className="text-destructive shrink-0 mt-0.5" />
                  <p className="text-xs text-foreground break-words">{bannedInfo.reason}</p>
                </div>
              </div>
              <button
                onClick={() => setBannedInfo(null)}
                className="mt-5 w-full py-2.5 rounded-xl text-sm font-semibold bg-destructive/90 hover:bg-destructive text-destructive-foreground transition-colors"
              >
                รับทราบ
              </button>
            </div>
          </div>
        </div>
      )}
    </AuthContext.Provider>
  );
};

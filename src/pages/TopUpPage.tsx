import { useState, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { useAuth } from "@/contexts/AuthContext";
import { useSiteSettings } from "@/contexts/SiteSettingsContext";
import { useLayoutConfig } from "@/hooks/useLayoutConfig";
import { Navigate, Link } from "react-router-dom";
import RedirectToLogin from "@/components/RedirectToLogin";
import { Wallet, Upload, CheckCircle, XCircle, History, X, CreditCard, ArrowRight, AlertTriangle, Ban, Copy, Check, Smartphone, Gift, Info, CircleCheck, Megaphone, Bell } from "lucide-react";
import PageBreadcrumb from "@/components/PageBreadcrumb";
import TopUpBankSlip from "@/components/topup/TopUpBankSlip";
import TopUpTrueWallet from "@/components/topup/TopUpTrueWallet";
import TopUpVoucher from "@/components/topup/TopUpVoucher";
import TopUpGiftCode from "@/components/topup/TopUpGiftCode";
import TopUpQR from "@/components/topup/TopUpQR";

import { db } from "@/lib/firebase";
import { collection, addDoc, doc, getDoc, setDoc, updateDoc, increment, serverTimestamp, query, where, getDocs, limit, runTransaction } from "firebase/firestore";
import { applyLedger, generateAttemptId } from "@/lib/walletLedger";
import { toast } from "sonner";
import { checkRateLimit, formatRetryTime } from "@/lib/rateLimiter";
import { logActivity } from "@/lib/activityLogger";
import { api } from "@/lib/api";
import { parseUserAgent, sendWebhook } from "@/lib/webhookSender";
import { invalidateCache } from "@/lib/firestoreCache";
import { logError, getErrorMessage } from "@/lib/errorLogger";
import { useNotifications } from "@/components/NotificationPanel";
import {
  topUpSuccessEmbed,
  topUpTrueWalletSuccessEmbed,
  duplicateSlipEmbed,
  wrongAccountBankEmbed,
  wrongAccountTrueWalletEmbed,
  topUpQrSuccessEmbed,
  giftCodeRedeemEmbed,
} from "@/lib/webhookTemplates";

// Hooks
import { useSlipFile } from "@/hooks/useSlipFile";
import { useTopUpWallet, type TopUpRecord } from "@/hooks/useTopUpWallet";
import { useTopUpHelpers } from "@/hooks/useTopUpHelpers";
import { safeAddTopUpHistory, flushTopUpHistoryQueue } from "@/lib/topUpHistory";

interface SlipData {
  transRef: string;
  date: string;
  amount: number;
  fee: number;
  sender: { name: string; bank: string; account: string };
  receiver: { name: string; bank: string; account: string };
  isDuplicate: boolean;
}

const imageAttachment = (prefix: string, dataUrl?: string | null) => {
  if (!dataUrl?.startsWith("data:image/")) return null;
  const contentType = dataUrl.match(/^data:([^;]+);/)?.[1] || "image/png";
  const ext = contentType.split("/")[1]?.replace("jpeg", "jpg") || "png";
  return { name: `${prefix}-${Date.now()}.${ext}`, contentType, dataUrl };
};

const TopUpPage = () => {
  const { user, profile } = useAuth();
  const { settings } = useSiteSettings();
  const { maxWidthClass } = useLayoutConfig();

  const topUpSettings = settings.topUp || { enabled: true, bankSlipEnabled: true, truewalletEnabled: true, voucherEnabled: true, giftCodeEnabled: false, truewalletFeeEnabled: false, truewalletFeePercent: 2.9, minTopUp: 0, maxTopUp: 0, qrEnabled: false, qrProvider: 'plernpay', qrPromptPayTarget: '' };
  const { addNotification } = useNotifications();

  // Custom hooks
  const bankSlip = useSlipFile();
  const truewalletSlip = useSlipFile();
  const wallet = useTopUpWallet(user?.uid);
  const { userDisplay, logSlipVerification, checkAndAutoBan } = useTopUpHelpers(user, profile, settings);

  // Local state
  const getDefaultMode = (): "bank" | "truewallet" | "voucher" | "giftcode" | "qr" => {
    if (topUpSettings.bankSlipEnabled) return "bank";
    if (topUpSettings.qrEnabled) return "qr";
    if (topUpSettings.truewalletEnabled) return "truewallet";
    if (topUpSettings.voucherEnabled) return "voucher";
    if (topUpSettings.giftCodeEnabled) return "giftcode";
    return "bank";
  };

  const [topUpMode, setTopUpMode] = useState<"bank" | "truewallet" | "voucher" | "giftcode" | "qr">(getDefaultMode());
  const [voucherUrl, setVoucherUrl] = useState("");
  const [verifying, setVerifying] = useState(false);
  const verifyLockRef = useRef(false);
  const giftCodeLockRef = useRef(false);
  const [verifyResult, setVerifyResult] = useState<SlipData | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [copiedRef, setCopiedRef] = useState(false);
  const [giftCodeInput, setGiftCodeInput] = useState("");
  const [redeemingGiftCode, setRedeemingGiftCode] = useState(false);
  const [slipPayload, setSlipPayload] = useState("");

  const webhookMeta = {
    userName: profile?.displayName || user?.displayName || user?.email || "-",
    userEmail: user?.email || "-",
    deviceInfo: typeof navigator !== "undefined"
      ? `${parseUserAgent(navigator.userAgent)} • ${navigator.platform || "Unknown"}`
      : "Unknown",
  };

  const topUpWebhookOptions = (event: string, transRef: string, attachment?: ReturnType<typeof imageAttachment> | null) => ({
    dedupeKey: `topup:${event}:${transRef || "-"}:${user?.uid || "-"}`,
    ...(attachment ? { attachments: [attachment] } : {}),
  });

  // Phase 5: Only Thunder + PlernPay are supported. Legacy provider settings are ignored.
  const activeSlipProvider = 'thunder' as const;
  const activeTrueWalletProvider = 'thunder' as const;
  const slip2goMode = false;
  const bankIsQr = false;
  const providerLabel = (p: string) => (({ thunder: 'Thunder', plernpay: 'PlernPay' } as Record<string,string>)[p] || p);

  if (!user) return <RedirectToLogin />;
  if (!topUpSettings.enabled) return (
    <div className="relative z-10 max-w-2xl mx-auto px-4 py-20 text-center">
      <Wallet size={48} className="mx-auto text-muted-foreground/30 mb-4" />
      <h2 className="text-lg font-bold text-foreground mb-2">ระบบเติมเงินปิดอยู่</h2>
      <p className="text-sm text-muted-foreground">ระบบเติมเงินถูกปิดชั่วคราว กรุณาติดต่อ Admin</p>
      <Link to="/" className="btn-glass px-4 py-2 text-sm mt-4 inline-block">กลับหน้าหลัก</Link>
    </div>
  );

  const resetAll = () => {
    bankSlip.reset();
    truewalletSlip.reset();
    setVoucherUrl("");
    setSlipPayload("");
    setVerifyResult(null);
    setVerifyError(null);
  };

  // ───────────────── SLIP TOP-UP (bank + TrueWallet) ─────────────────
  // The server (verify-slip action "topup") verifies the slip, checks the
  // receiver, blocks replays and credits the wallet in one transaction. The
  // browser only uploads the slip and then handles UI, webhooks and logs.
  const runSlipTopUp = async (type: "bank" | "truewallet") => {
    if (verifyLockRef.current) return;
    const slipFile = type === "bank" ? bankSlip : truewalletSlip;
    if (!slipFile.slipImage) { toast.error(type === "bank" ? "กรุณาอัปโหลดรูปสลิปก่อน" : "กรุณาอัปโหลดรูปสลิป TrueWallet ก่อน"); return; }
    if (type === "truewallet" && (settings.truewalletPhone || "").replace(/\D/g, "").length < 9) {
      toast.error("Admin ยังไม่ได้ตั้งค่าเบอร์ TrueWallet ปลายทาง — ระบบเติมสลิป TrueWallet ถูกปิดจนกว่าจะตั้งค่า");
      setVerifyError("ยังไม่ได้ตั้งค่าเบอร์ TrueWallet ของร้าน — กรุณาแจ้ง Admin");
      return;
    }
    const rl = checkRateLimit("topup", user?.uid);
    if (!rl.allowed) { toast.error(`เติมเงินบ่อยเกินไป กรุณารออีก ${formatRetryTime(rl.retryAfterMs)}`); return; }

    verifyLockRef.current = true;
    setVerifying(true); setVerifyResult(null); setVerifyError(null);
    const channel = type === "bank" ? "สลิปธนาคาร" : "TrueWallet";
    const attachment = imageAttachment(type === "bank" ? "bank-slip" : "truewallet-slip", slipFile.slipImage);

    try {
      const { getIdToken } = await import("@/lib/firebaseIdToken");
      const idToken = await getIdToken();
      const { data, error } = await api.functions.invoke('verify-slip', {
        body: { action: "topup", type, base64: slipFile.slipImage, idToken },
      });
      if (error) throw new Error(error.message);
      if (!data?.slipData) {
        const errMsg = data?.error?.message || data?.error || "ตรวจสอบสลิปไม่สำเร็จ";
        setVerifyError(String(errMsg)); toast.error(String(errMsg)); return;
      }

      const slipData: SlipData = data.slipData;
      const logBase = { method: type, amount: slipData.amount, transRef: slipData.transRef, senderName: slipData.sender.name, senderBank: slipData.sender.bank, receiverName: slipData.receiver.name, receiverBank: slipData.receiver.bank, slipImage: slipFile.slipImage };

      if (data.status === "duplicate") {
        setVerifyResult({ ...slipData, isDuplicate: true });
        setVerifyError("สลิปนี้เคยถูกใช้แล้ว"); toast.error("สลิปนี้เคยถูกใช้แล้ว!");
        logSlipVerification({ ...logBase, result: "duplicate", errorMessage: data.source }).catch(() => {});
        sendWebhook(settings, "topUp", [duplicateSlipEmbed({
          userDisplay, ...webhookMeta, amount: slipData.amount, transRef: slipData.transRef, channel, source: data.source || "-",
          senderInfo: `${slipData.sender.bank} - ${slipData.sender.name}`, senderName: slipData.sender.name, senderBank: slipData.sender.bank,
          receiverName: slipData.receiver.name, receiverBank: slipData.receiver.bank, date: slipData.date, brandName: settings.brandName,
          slipAttachmentName: attachment?.name,
        })], topUpWebhookOptions("duplicate", slipData.transRef, attachment)).catch((e) => logError(`${type}.dupWebhook`, e));
        if (data.source !== "Thunder API") await checkAndAutoBan(user!.uid, userDisplay, "สลิปซ้ำ");
        wallet.loadHistory(); return;
      }

      if (data.status === "wrong_account") {
        const errMsg = String(data.error || "บัญชีปลายทางไม่ตรง");
        setVerifyError(errMsg); toast.error(type === "bank" ? "❌ สลิปนี้ไม่ได้โอนเข้าบัญชีร้าน!" : "❌ สลิปนี้ไม่ได้โอนเข้า TrueWallet ร้าน!");
        logSlipVerification({ ...logBase, result: "failed", errorMessage: errMsg }).catch(() => {});
        const embed = type === "bank"
          ? wrongAccountBankEmbed({
            userDisplay, ...webhookMeta, amount: slipData.amount, transRef: slipData.transRef,
            senderBank: slipData.sender.bank, senderName: slipData.sender.name,
            receiverBank: slipData.receiver.bank, receiverName: slipData.receiver.name, receiverAccount: slipData.receiver.account,
            channel, date: slipData.date, reasons: data.reasons || [errMsg],
            thunderMatch: data.matchedAccount ? `✅ ${data.matchedAccount.nameTh || data.matchedAccount.nameEn}` : "❌ ไม่พบใน Whitelist",
            localAccounts: data.configuredAccounts?.length ? data.configuredAccounts.join(', ') : undefined,
            brandName: settings.brandName, slipAttachmentName: attachment?.name,
          })
          : wrongAccountTrueWalletEmbed({
            userDisplay, ...webhookMeta, amount: slipData.amount, transRef: slipData.transRef,
            senderName: slipData.sender.name, receiverName: slipData.receiver.name, receiverPhone: data.maskedPhone || "-", shopPhone: data.shopPhone || "-",
            date: slipData.date, brandName: settings.brandName, slipAttachmentName: attachment?.name,
          });
        sendWebhook(settings, "topUp", [embed], topUpWebhookOptions("wrong-account", slipData.transRef, attachment)).catch((e) => logError(`${type}.wrongAccountWebhook`, e));
        await checkAndAutoBan(user!.uid, userDisplay, errMsg);
        wallet.loadHistory(); return;
      }

      if (data.status !== "success") {
        const errMsg = String(data.error || "เติมเงินไม่สำเร็จ");
        setVerifyError(errMsg); toast.error(errMsg);
        logSlipVerification({ ...logBase, result: "failed", errorMessage: errMsg }).catch(() => {});
        wallet.loadHistory(); return;
      }

      // ── Credited by the server ──
      setVerifyResult(slipData);
      const creditAmount = Number(data.creditAmount) || slipData.amount;
      const feeEnabled = type === "truewallet" && creditAmount !== slipData.amount;
      sendWebhook(settings, "topUp", [type === "bank"
        ? topUpSuccessEmbed({
          userDisplay, ...webhookMeta, amount: slipData.amount, transRef: slipData.transRef,
          senderBank: slipData.sender.bank, senderName: slipData.sender.name,
          receiverBank: slipData.receiver.bank, receiverName: slipData.receiver.name,
          date: slipData.date, channel, brandName: settings.brandName, slipAttachmentName: attachment?.name,
        })
        : topUpTrueWalletSuccessEmbed({
          userDisplay, ...webhookMeta, amount: slipData.amount, creditAmount,
          feeEnabled, feePercent: topUpSettings.truewalletFeePercent,
          transRef: slipData.transRef, senderName: slipData.sender.name, receiverName: slipData.receiver.name, receiverBank: slipData.receiver.bank,
          date: slipData.date, channel, brandName: settings.brandName, slipAttachmentName: attachment?.name,
        })], topUpWebhookOptions("success", slipData.transRef, attachment)).catch((e) => logError(`${type}.successWebhook`, e));
      logActivity(user!, profile, "topup", `เติมเงิน${type === "bank" ? "" : " TrueWallet"} ฿${slipData.amount.toLocaleString()} (Ref: ${slipData.transRef})`).catch((e) => logError(`${type}.logActivity`, e));
      logSlipVerification({ ...logBase, result: "success" }).catch((e) => logError(`${type}.logSlipVerification`, e));

      const feeNote = feeEnabled ? ` (หลังหัก ${topUpSettings.truewalletFeePercent}% = ฿${creditAmount.toLocaleString()})` : "";
      try { wallet.setBalance(prev => prev + creditAmount); } catch (e) { logError(`${type}.setBalance`, e); }
      toast.success(`เติมเงิน${type === "bank" ? "" : " TrueWallet"}สำเร็จ ฿${slipData.amount.toLocaleString()}${feeNote}`);
      addNotification("credit", "เติมเงินสำเร็จ", `เติมเงินผ่าน${channel} ฿${slipData.amount.toLocaleString()}${feeNote}`, "/wallet");
      invalidateCache();
      wallet.loadHistory();
    } catch (err) {
      const msg = getErrorMessage(err);
      setVerifyError(msg); toast.error(msg);
      logSlipVerification({ method: type, result: "failed", amount: 0, transRef: "-", errorMessage: msg, slipImage: slipFile.slipImage }).catch(() => {});
      wallet.loadHistory();
    } finally {
      verifyLockRef.current = false;
      setVerifying(false);
    }
  };
  const verifySlip = () => runSlipTopUp("bank");
  const verifyTrueWallet = () => runSlipTopUp("truewallet");
  // ───────────────── VOUCHER VERIFY ─────────────────
  const verifyVoucher = async () => {
    if (verifyLockRef.current) return;
    if (!voucherUrl.trim()) { toast.error("กรุณาวางลิงก์ซองอั่งเปา"); return; }
    if (!voucherUrl.includes("gift.truemoney.com") && !voucherUrl.match(/[0-9A-Za-z]{35}/)) { toast.error("ลิงก์ซองไม่ถูกต้อง กรุณาวางลิงก์ gift.truemoney.com"); return; }
    const truewalletPhone = settings.truewalletPhone;
    if (!truewalletPhone) { toast.error("Admin ยังไม่ได้ตั้งค่าเบอร์ TrueWallet สำหรับรับเงิน"); return; }
    const rl = checkRateLimit("topup", user?.uid);
    if (!rl.allowed) { toast.error(`เติมเงินบ่อยเกินไป กรุณารออีก ${formatRetryTime(rl.retryAfterMs)}`); return; }

    verifyLockRef.current = true;
    setVerifying(true); setVerifyResult(null); setVerifyError(null);

    // Parse voucher code up-front so it's available even if request fails
    const voucherParts = voucherUrl.split("v=");
    const rawCode = (voucherParts[1] || voucherParts[0]).match(/[0-9A-Za-z]+/);
    const voucherCode = rawCode?.[0] || voucherUrl.trim().slice(0, 35);

    // Defensive history-write helper: never let a logging failure swallow the attempt
    const safeAddHistory = async (payload: any) => {
      try {
        await safeAddTopUpHistory({ ...payload, createdAt: serverTimestamp() });
      } catch (e) {
        logError("voucher.addHistory", e);
        // Retry once after short delay
        try {
          await new Promise(r => setTimeout(r, 800));
          await safeAddTopUpHistory({ ...payload, createdAt: serverTimestamp(), retryWrite: true });
        } catch (e2) { logError("voucher.addHistory.retry", e2); }
      }
    };

    try {
      // ── New tw-angpao flow: edge function does the redeem AND atomically
      //    credits wallets/{uid} + writes processedSlips guard + walletLedger.
      //    Client no longer calls applyLedger here (would double-credit).
      const { data, error } = await api.functions.invoke('redeem-angpao', {
        body: { voucherCode, mobile: truewalletPhone, uid: user!.uid },
      });
      if (error) throw new Error(error.message);
      if (!data?.success) {
        const errMsg = data?.message || "ไม่สามารถรับซองอั่งเปาได้";
        setVerifyError(errMsg); toast.error(errMsg);
        await safeAddHistory({ userId: user!.uid, userEmail: user!.email, userName: userDisplay, amount: 0, transRef: voucherCode, status: "failed", method: "voucher", error: errMsg, errorMessage: errMsg, voucherUrl: voucherUrl.trim() });
        await logSlipVerification({ method: "truewallet", result: "failed", amount: 0, transRef: voucherCode, errorMessage: `[ซองอั่งเปา] ${errMsg}` });
        wallet.loadHistory(); return;
      }

      const amount = Number(data.amount) || 0;
      const ownerName = data.ownerName || "-";
      const transRef = voucherCode;
      const slipData: SlipData = {
        transRef, date: new Date().toISOString(), amount, fee: 0,
        sender: { name: ownerName, bank: "TrueWallet", account: "-" },
        receiver: { name: profile?.displayName || profile?.email || user?.email || "-", bank: "TrueWallet", account: "-" },
        isDuplicate: false,
      };
      setVerifyResult(slipData);

      const voucherAttemptId = generateAttemptId("voucher");
      const voucherCredit = amount; // server credits gross amount; fee setting kept for legacy UI only
      void topUpSettings; void applyLedger; // (no client-side ledger here)
      await safeAddHistory({ userId: user!.uid, userEmail: user!.email, userName: userDisplay, amount, transRef, status: "success", slipData, method: "voucher", voucherUrl: voucherUrl.trim(), creditAmount: voucherCredit, attemptId: voucherAttemptId, serverCredited: true });

      await logActivity(user!, profile, "topup", `เติมเงินซองอั่งเปา ฿${amount.toLocaleString()} จาก ${ownerName} (Code: ${transRef.substring(0, 8)}...)`);
      await logSlipVerification({ method: "truewallet", result: "success", amount, transRef, senderName: ownerName, senderBank: "TrueWallet (ซอง)", receiverName: profile?.displayName || user?.email || "-", receiverBank: "TrueWallet" });

      try {
        await sendWebhook(settings, "topUp", [topUpTrueWalletSuccessEmbed({
          userDisplay, ...webhookMeta, amount, creditAmount: voucherCredit,
          feeEnabled: false, feePercent: 0,
          transRef, senderName: ownerName, receiverName: slipData.receiver.name, receiverBank: "TrueWallet",
          date: slipData.date, channel: "ซองอั่งเปา TrueWallet", brandName: settings.brandName,
        })], topUpWebhookOptions("success", transRef));
      } catch (err) { logError("voucher.successWebhook", err); }

      wallet.loadBalance(); invalidateCache(); wallet.loadHistory();
      toast.success(`เติมเงิน ฿${amount.toLocaleString()} สำเร็จ!`);
      addNotification("credit", "เติมเงินซองอั่งเปาสำเร็จ", `฿${amount.toLocaleString()}`, "/wallet");
    } catch (err) {
      const errMsg = getErrorMessage(err);
      setVerifyError(errMsg); toast.error(errMsg);
      // Always log the attempt — this fixes the bug where envelope top-ups vanish on errors
      await safeAddHistory({ userId: user!.uid, userEmail: user!.email, userName: userDisplay, amount: 0, transRef: voucherCode, status: "failed", method: "voucher", error: errMsg, errorMessage: errMsg, voucherUrl: voucherUrl.trim() });
      await logSlipVerification({ method: "truewallet", result: "failed", amount: 0, transRef: voucherCode, errorMessage: `[ซองอั่งเปา] ${errMsg}` });
      wallet.loadHistory();
    } finally {
      verifyLockRef.current = false;
      setVerifying(false);
    }
  };

  const copyRef = (ref: string) => { navigator.clipboard.writeText(ref); setCopiedRef(true); setTimeout(() => setCopiedRef(false), 2000); };
  const formatDate = (ts: any) => { if (!ts) return "-"; const d = ts.toDate ? ts.toDate() : new Date(ts); return d.toLocaleDateString("th-TH", { day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" }); };

  return (
    <div className={`relative z-10 ${maxWidthClass()} mx-auto px-4 sm:px-6 py-6`} onPaste={bankSlip.handlePaste}>
      <PageBreadcrumb items={[{ label: "เมนู", path: "/hub" }, { label: "เติมเงิน" }]} title="เติมเงิน" subtitle="อัปโหลดสลิปโอนเงินเพื่อเติมเงินเข้ากระเป๋า" icon={Wallet} />

      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="space-y-5">

        {/* Top-Up Notice Message */}
        {topUpSettings.noticeMessage && (() => {
          const colorMap: Record<string, any> = {
            amber: { border: "border-amber-500/20", bg: "bg-amber-500/5", iconBg: "bg-amber-500/15", iconBorder: "border-amber-500/20", text: "text-amber-500" },
            green: { border: "border-emerald-500/20", bg: "bg-emerald-500/5", iconBg: "bg-emerald-500/15", iconBorder: "border-emerald-500/20", text: "text-emerald-500" },
            red: { border: "border-red-500/20", bg: "bg-red-500/5", iconBg: "bg-red-500/15", iconBorder: "border-red-500/20", text: "text-red-500" },
            blue: { border: "border-blue-500/20", bg: "bg-blue-500/5", iconBg: "bg-blue-500/15", iconBorder: "border-blue-500/20", text: "text-blue-500" },
          };
          const c = colorMap[topUpSettings.noticeColor || "amber"];
          const iconMap: Record<string, any> = { warning: AlertTriangle, info: Info, success: CircleCheck, megaphone: Megaphone, bell: Bell };
          const NoticeIcon = iconMap[topUpSettings.noticeIcon || "warning"];
          return (
            <div className={`glass-card !p-4 !rounded-2xl ${c.border} ${c.bg}`}>
              <div className="flex items-start gap-3">
                <div className={`w-8 h-8 rounded-lg ${c.iconBg} border ${c.iconBorder} flex items-center justify-center shrink-0 mt-0.5`}>
                  <NoticeIcon size={16} className={c.text} />
                </div>
                <div>
                  <p className={`text-xs font-bold ${c.text} mb-1`}>📢 ข้อความจากร้าน</p>
                  <p className="text-sm text-foreground whitespace-pre-line">{topUpSettings.noticeMessage}</p>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Bank Account Info */}
        {((settings.bankAccounts && settings.bankAccounts.length > 0) || settings.bankAccountInfo) && (
          <div className="glass-card !p-5 !rounded-2xl border-primary/15">
            <div className="flex items-center gap-2.5 mb-3">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-primary/20 to-accent/20 border border-primary/15 flex items-center justify-center">
                <CreditCard size={18} className="text-primary" />
              </div>
              <div>
                <p className="text-sm font-bold text-foreground">ข้อมูลบัญชีสำหรับโอนเงิน</p>
                <p className="text-[10px] text-muted-foreground">โอนเงินแล้วอัปโหลดสลิปด้านล่าง</p>
              </div>
            </div>
            {settings.bankAccounts && settings.bankAccounts.filter((a: any) => a.enabled).length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {settings.bankAccounts.filter((a: any) => a.enabled).map((acc: any) => {
                  const bankColors: Record<string, string> = { SCB: "#4E2A84", KBANK: "#138F2D", KTB: "#1BA5E0", BBL: "#1E3A8A", BAY: "#FFC107", TMBThanachart: "#0066FF", GSB: "#E91E8C", PromptPay: "#003B71", TrueWallet: "#22C55E" };
                  const color = acc.customColor || bankColors[acc.bankName] || "#6B7280";
                  const bankLabels: Record<string, string> = { SCB: "ไทยพาณิชย์", KBANK: "กสิกรไทย", KTB: "กรุงไทย", BBL: "กรุงเทพ", BAY: "กรุงศรี", TMBThanachart: "TTB", GSB: "ออมสิน", PromptPay: "PromptPay", TrueWallet: "TrueWallet" };
                  return (
                    <div key={acc.id} className="rounded-xl border border-border/30 bg-background/60 overflow-hidden">
                      <div className="h-1" style={{ backgroundColor: color }} />
                      <div className="p-3 space-y-1">
                        <p className="text-xs font-bold text-foreground">{bankLabels[acc.bankName] || acc.bankName}</p>
                        {acc.accountName && <p className="text-[11px] text-muted-foreground">{acc.accountName}</p>}
                        <p className="text-sm font-mono font-semibold text-foreground tracking-wide">{acc.accountNumber}</p>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : settings.bankAccountInfo ? (
              <div className="whitespace-pre-wrap text-sm text-foreground bg-muted/20 rounded-xl p-4 border border-border">{settings.bankAccountInfo}</div>
            ) : null}
          </div>
        )}

        {/* Balance Card */}
        <div className="glass-card !p-5 !rounded-2xl">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-primary/20 to-accent/20 border border-primary/15 flex items-center justify-center">
                <Wallet size={22} className="text-primary" />
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wider text-muted-foreground/70 font-medium">ยอดเงินคงเหลือ</p>
                {wallet.loadingBalance ? (
                  <div className="h-7 w-24 bg-muted/20 rounded animate-pulse" />
                ) : (
                  <p className="text-2xl font-bold text-foreground">฿{wallet.balance.toLocaleString("th-TH", { minimumFractionDigits: 2 })}</p>
                )}
              </div>
            </div>
            <button onClick={wallet.toggleHistory} className="btn-glass px-3 py-2 text-xs flex items-center gap-1.5">
              <History size={14} /><span className="text-[11px] font-medium">ประวัติ</span>
            </button>
          </div>
        </div>

        {/* Top-up History */}
        <AnimatePresence>
          {wallet.showHistory && (
            <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
              <div className="glass-card !p-4 !rounded-xl space-y-2">
                <h3 className="text-xs font-semibold text-foreground flex items-center gap-2"><History size={14} className="text-primary" /> ประวัติเติมเงิน</h3>
                {wallet.topUpHistory.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground/60 text-center py-4">ยังไม่มีประวัติ</p>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto">
                    {wallet.topUpHistory.map((record) => (
                      <div key={record.id} className={`flex items-center justify-between p-3 rounded-xl border transition-all ${record.status === "success" ? "bg-primary/5 border-primary/15" : record.status === "duplicate" ? "bg-yellow-500/5 border-yellow-500/15" : "bg-destructive/5 border-destructive/15"}`}>
                        <div className="flex items-center gap-2.5">
                          <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${record.status === "success" ? "bg-primary/15" : record.status === "duplicate" ? "bg-yellow-500/15" : "bg-destructive/15"}`}>
                            {record.status === "success" ? <CheckCircle size={14} className="text-primary" /> : record.status === "duplicate" ? <Ban size={14} className="text-yellow-500" /> : <XCircle size={14} className="text-destructive" />}
                          </div>
                          <div>
                            <p className="text-[11px] font-medium text-foreground">{record.status === "success" ? "เติมสำเร็จ" : record.status === "duplicate" ? "สลิปซ้ำ" : "ไม่สำเร็จ"}</p>
                            <p className="text-[9px] text-muted-foreground/60">Ref: {record.transRef}</p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className={`text-xs font-bold ${record.status === "success" ? "text-primary" : "text-muted-foreground"}`}>{record.status === "success" ? "+" : ""}฿{record.amount.toLocaleString()}</p>
                          <p className="text-[9px] text-muted-foreground/50">{formatDate(record.createdAt)}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Upload Section */}
        <div className="glass-card !p-5 !rounded-2xl space-y-4">
          {/* Mode Tabs */}
          <div className="flex gap-2 p-1 bg-muted/10 rounded-xl border border-border/20 overflow-x-auto">
            {topUpSettings.bankSlipEnabled && (
              <button onClick={() => { setTopUpMode("bank"); resetAll(); }} className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap ${topUpMode === "bank" ? "bg-primary/15 text-primary border border-primary/20 shadow-sm" : "text-muted-foreground hover:text-foreground hover:bg-muted/10"}`}>
                <CreditCard size={14} /> {bankIsQr ? "QR เติมเงิน" : "สลิปธนาคาร"}
              </button>
            )}
            {topUpSettings.truewalletEnabled && (
              <button onClick={() => { setTopUpMode("truewallet"); resetAll(); }} className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap ${topUpMode === "truewallet" ? "bg-orange-500/15 text-orange-500 border border-orange-500/20 shadow-sm" : "text-muted-foreground hover:text-foreground hover:bg-muted/10"}`}>
                <Smartphone size={14} /> TrueWallet
              </button>
            )}
            {topUpSettings.voucherEnabled && (
              <button onClick={() => { setTopUpMode("voucher"); resetAll(); }} className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap ${topUpMode === "voucher" ? "bg-emerald-500/15 text-emerald-500 border border-emerald-500/20 shadow-sm" : "text-muted-foreground hover:text-foreground hover:bg-muted/10"}`}>
                <Gift size={14} /> ซองอั่งเปา
              </button>
            )}
            {topUpSettings.giftCodeEnabled && (
              <button onClick={() => { setTopUpMode("giftcode"); resetAll(); }} className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap ${topUpMode === "giftcode" ? "bg-purple-500/15 text-purple-500 border border-purple-500/20 shadow-sm" : "text-muted-foreground hover:text-foreground hover:bg-muted/10"}`}>
                <Gift size={14} /> Gift Code
              </button>
            )}
            {topUpSettings.qrEnabled && !bankIsQr && (
              <button onClick={() => { setTopUpMode("qr"); resetAll(); }} className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-medium transition-all whitespace-nowrap ${topUpMode === "qr" ? "bg-blue-500/15 text-blue-500 border border-blue-500/20 shadow-sm" : "text-muted-foreground hover:text-foreground hover:bg-muted/10"}`}>
                <CreditCard size={14} /> QR Code
              </button>
            )}
          </div>

          {/* TrueWallet Fee Notice */}
          {topUpSettings.truewalletFeeEnabled && (topUpMode === "truewallet" || topUpMode === "voucher") && (
            <div className="flex items-center gap-2 p-3 rounded-xl bg-yellow-500/5 border border-yellow-500/15">
              <AlertTriangle size={14} className="text-yellow-500 shrink-0" />
              <p className="text-[10px] text-yellow-500">การเติมผ่าน TrueWallet จะถูกหักค่าธรรมเนียม {topUpSettings.truewalletFeePercent}%</p>
            </div>
          )}

          {/* Mode hint (no provider exposure) */}
          {topUpMode === "bank" && (slip2goMode || bankIsQr) && (
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-primary/5 border border-primary/15">
              <CircleCheck size={13} className="text-primary shrink-0" />
              <p className="text-[10px] text-muted-foreground">
                {bankIsQr && <span className="text-blue-500">กรอกจำนวนเงิน → สร้าง QR → สแกนจ่าย</span>}
                {slip2goMode && <span className="text-yellow-500">กรุณาวาง QR payload จากสลิป</span>}
              </p>
            </div>
          )}

          {topUpMode === "bank" ? (
            bankIsQr ? (
              <TopUpQR
                userId={user.uid}
                minAmount={topUpSettings.minTopUp || 0}
                maxAmount={topUpSettings.maxTopUp || 0}
                provider="plernpay"
                promptpayTarget={topUpSettings.qrPromptPayTarget || ''}
                onPaid={async ({ amount, reference }) => {
                  try {
                    // Wallet + history were credited server-side (topup-qr mark_credited).
                    await logActivity(user, profile, "topup", `เติมเงิน QR (PlernPay) ฿${amount.toLocaleString()} (Ref: ${reference})`);
                    wallet.setBalance(prev => prev + amount);
                    toast.success(`เติมเงินสำเร็จ ฿${amount.toLocaleString()}`);
                    addNotification("credit", "เติมเงิน QR สำเร็จ", `฿${amount.toLocaleString()}`, "/wallet");
                    try {
                      await sendWebhook(settings, "topUpQR", [topUpQrSuccessEmbed({
                        userDisplay, amount, reference, provider: "plernpay", brandName: settings.brandName,
                      })], { dedupeKey: `qr:${reference}` });
                    } catch (e) { logError("qr.legacy.webhook", e); }
                    invalidateCache();
                    wallet.loadHistory();
                  } catch (e) {
                    logError("qr.creditWallet", e);
                    toast.error(getErrorMessage(e));
                  }
                }}
              />
            ) : (
              <TopUpBankSlip
                slipImage={bankSlip.slipImage}
                verifying={verifying}
                verifyResult={verifyResult}
                verifyError={verifyError}
                onFileSelect={bankSlip.handleFileSelect}
                onVerify={verifySlip}
                onReset={resetAll}
                payloadMode={slip2goMode}
                payload={slipPayload}
                onPayloadChange={(v) => { setSlipPayload(v); setVerifyResult(null); setVerifyError(null); }}
              />
            )
          ) : topUpMode === "truewallet" ? (
            <TopUpTrueWallet slipImage={truewalletSlip.slipImage} verifying={verifying} verifyResult={verifyResult} verifyError={verifyError} onFileSelect={truewalletSlip.handleFileSelect} onPaste={truewalletSlip.handlePaste} onVerify={verifyTrueWallet} onReset={resetAll} />
          ) : topUpMode === "voucher" ? (
            <TopUpVoucher voucherUrl={voucherUrl} verifying={verifying} verifyResult={verifyResult} verifyError={verifyError} truewalletPhone={settings.truewalletPhone || ""} onUrlChange={(url) => { setVoucherUrl(url); setVerifyResult(null); setVerifyError(null); }} onVerify={verifyVoucher} />
          ) : topUpMode === "giftcode" ? (
            <TopUpGiftCode
              giftCodeInput={giftCodeInput} redeeming={redeemingGiftCode} onCodeChange={setGiftCodeInput}
              onRedeem={async () => {
                if (giftCodeLockRef.current) return;
                if (!giftCodeInput.trim()) return;
                giftCodeLockRef.current = true;
                setRedeemingGiftCode(true);
                try {
                  // Server-side redemption: edge function (service account) validates
                  // the code, checks per-user duplicate guard, and increments usedCount.
                  const idToken = await user!.getIdToken();
                  const { data, error } = await api.functions.invoke("redeem-giftcode", {
                    body: { code: giftCodeInput.trim() },
                    headers: { Authorization: `Bearer ${idToken}` },
                  });
                  if (error) throw error;
                  if (!data?.success) {
                    toast.error(data?.message || "แลก Gift Code ไม่สำเร็จ");
                    setRedeemingGiftCode(false);
                    giftCodeLockRef.current = false;
                    return;
                  }
                  // The server already credited the wallet and wrote history.
                  const result = { id: data.id as string, code: data.code as string, amount: Number(data.amount) };
                  const giftAttemptId = generateAttemptId("gift");
                  await logActivity(user!, profile, "topup", `เติมเงิน Gift Code ฿${result.amount.toLocaleString()} (Code: ${result.code})`);
                  wallet.setBalance(prev => prev + result.amount);
                  toast.success(`เติมเงิน ฿${result.amount.toLocaleString()} สำเร็จ!`);
                  addNotification("credit", "เติมเงิน Gift Code สำเร็จ", `฿${result.amount.toLocaleString()}`, "/wallet");
                  try {
                    await sendWebhook(settings, "giftCode", [giftCodeRedeemEmbed({
                      userDisplay, code: result.code, amount: result.amount, attemptId: giftAttemptId, brandName: settings.brandName,
                    })], { dedupeKey: `gift:${giftAttemptId}` });
                  } catch (e) { logError("giftCode.webhook", e); }
                  setGiftCodeInput(""); wallet.loadHistory();
                } catch (err) {
                  logError("giftCode.redeem", err);
                  toast.error(getErrorMessage(err));
                } finally {
                  giftCodeLockRef.current = false;
                  setRedeemingGiftCode(false);
                }
              }}

            />
          ) : topUpMode === "qr" ? (
            <TopUpQR
              userId={user.uid}
              minAmount={topUpSettings.minTopUp || 0}
              maxAmount={topUpSettings.maxTopUp || 0}
              provider={'plernpay' as any}
              promptpayTarget={topUpSettings.qrPromptPayTarget || ''}
              onPaid={async ({ amount, reference }) => {
                try {
                  // Wallet + history were credited server-side (topup-qr mark_credited).
                  await logActivity(user, profile, "topup", `เติมเงิน QR ฿${amount.toLocaleString()} (Ref: ${reference})`);
                  wallet.setBalance(prev => prev + amount);
                  toast.success(`เติมเงินสำเร็จ ฿${amount.toLocaleString()}`);
                  addNotification("credit", "เติมเงิน QR สำเร็จ", `฿${amount.toLocaleString()}`, "/wallet");
                  try {
                    await sendWebhook(settings, "topUpQR", [topUpQrSuccessEmbed({
                      userDisplay, amount, reference, provider: topUpSettings.qrProvider || "plernpay", brandName: settings.brandName,
                    })], { dedupeKey: `qr:${reference}` });
                  } catch (e) { logError("qr.webhook", e); }
                  invalidateCache();
                  wallet.loadHistory();
                } catch (e) {
                  logError("qr.creditWallet", e);
                  toast.error(getErrorMessage(e));
                }
              }}
            />
          ) : null}
        </div>

        {/* Verify Result */}
        <AnimatePresence>
          {verifyResult && (
            <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -12 }}>
              <div className={`glass-card !p-5 !rounded-2xl border-2 ${verifyResult.isDuplicate ? "!border-yellow-500/30" : "!border-primary/30"}`}>
                <div className="flex items-center gap-3 mb-4">
                  <div className={`w-11 h-11 rounded-xl flex items-center justify-center ${verifyResult.isDuplicate ? "bg-yellow-500/15" : "bg-primary/15"}`}>
                    {verifyResult.isDuplicate ? <AlertTriangle size={20} className="text-yellow-500" /> : <CheckCircle size={20} className="text-primary" />}
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-foreground">{verifyResult.isDuplicate ? "สลิปซ้ำ!" : "ตรวจสอบสำเร็จ!"}</h3>
                    <p className="text-[10px] text-muted-foreground/60">{verifyResult.isDuplicate ? "สลิปนี้เคยถูกใช้แล้ว" : "เติมเงินเข้ากระเป๋าเรียบร้อย"}</p>
                  </div>
                </div>
                <div className="space-y-2.5">
                  {[
                    { label: "จำนวนเงิน", value: `฿${verifyResult.amount.toLocaleString("th-TH", { minimumFractionDigits: 2 })}`, highlight: true },
                    { label: "Ref", value: verifyResult.transRef, copyable: true },
                    { label: "วันที่", value: new Date(verifyResult.date).toLocaleDateString("th-TH", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }) },
                    { label: "ผู้โอน", value: `${verifyResult.sender.name} (${verifyResult.sender.bank})` },
                    { label: "ผู้รับ", value: `${verifyResult.receiver.name} (${verifyResult.receiver.bank})` },
                  ].map((row) => (
                    <div key={row.label} className="flex items-center justify-between py-2 px-3 rounded-lg bg-muted/5 border border-border/10">
                      <span className="text-[10px] text-muted-foreground/70">{row.label}</span>
                      <div className="flex items-center gap-1.5">
                        <span className={`text-[11px] font-medium ${row.highlight ? "text-primary text-sm font-bold" : "text-foreground"}`}>{row.value}</span>
                        {row.copyable && (
                          <button onClick={() => copyRef(verifyResult.transRef)} className="p-1 hover:bg-primary/10 rounded transition-colors">
                            {copiedRef ? <Check size={10} className="text-primary" /> : <Copy size={10} className="text-muted-foreground/50" />}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <button onClick={resetAll} className="w-full mt-4 btn-glass py-2.5 rounded-xl text-xs font-medium flex items-center justify-center gap-2">
                  <Upload size={14} /> เติมเงินอีกครั้ง
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Error */}
        <AnimatePresence>
          {verifyError && !verifyResult && (
            <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -12 }}>
              <div className="glass-card !p-4 !rounded-xl !border-destructive/30 bg-destructive/5">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-destructive/15 flex items-center justify-center shrink-0"><XCircle size={18} className="text-destructive" /></div>
                  <div>
                    <h4 className="text-xs font-semibold text-foreground">ตรวจสอบไม่สำเร็จ</h4>
                    <p className="text-[10px] text-muted-foreground/70 mt-0.5">{verifyError}</p>
                  </div>
                </div>
                <button onClick={resetAll} className="w-full mt-3 btn-glass py-2 rounded-lg text-[11px] font-medium">ลองใหม่</button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  );
};

export default TopUpPage;

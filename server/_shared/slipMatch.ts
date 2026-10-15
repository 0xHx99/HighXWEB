// Receiver checks for top-up slips, moved from TopUpPage.tsx so the decision
// to credit is made on the server. Pure functions — no I/O.

const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");

/** Bank slip: receiver account/name must match the shop's configured accounts. */
export function checkBankReceiver(settings: any, raw: any, thunderMatchedAccount: unknown): { ok: boolean; reasons: string[]; configuredAccounts: string[] } {
  const reasons: string[] = [];
  if (thunderMatchedAccount === null) reasons.push("Thunder API: ไม่พบบัญชีปลายทางในรายการ Whitelist");

  const configured: string[] = [];
  const legacy = digits(settings?.matchReceiverAccount);
  if (legacy.length >= 4) configured.push(legacy);
  for (const acc of settings?.matchReceiverAccounts || []) {
    const n = digits(acc?.accountNumber);
    if (n.length >= 4) configured.push(n);
  }

  const receiverAccountDisplay = String(raw?.receiver?.account?.bank?.account || raw?.receiver?.account?.proxy?.account || "");
  let accountOk = true;
  if (configured.length) {
    const bankAcc = digits(raw?.receiver?.account?.bank?.account);
    const proxyAcc = digits(raw?.receiver?.account?.proxy?.account);
    const merchantId = digits(raw?.receiver?.merchantId);
    const visibleTail = receiverAccountDisplay.match(/(\d+)$/)?.[1] || "";
    const strictMatch = (slipAcc: string, cfg: string) => {
      if (!cfg || cfg.length < 4) return false;
      if (slipAcc && slipAcc.length >= 4) {
        const n = Math.min(slipAcc.length, cfg.length, 6);
        if (slipAcc.slice(-n) === cfg.slice(-n)) return true;
        if (cfg.includes(slipAcc) || slipAcc.includes(cfg)) return true;
      }
      return visibleTail.length >= 4 && cfg.slice(-visibleTail.length) === visibleTail;
    };
    accountOk = configured.some((c) => strictMatch(bankAcc, c) || strictMatch(proxyAcc, c) || strictMatch(merchantId, c));
    if (!accountOk) reasons.push(`เลขบัญชีปลายทางไม่ตรง (สลิป: ${receiverAccountDisplay || "-"}, ร้าน: ${configured.join(", ")})`);
  }

  let nameOk = true;
  const cfgName = String(settings?.matchReceiverName || "").trim().toLowerCase();
  if (cfgName.length >= 2) {
    const th = String(raw?.receiver?.account?.name?.th || "").toLowerCase();
    const en = String(raw?.receiver?.account?.name?.en || "").toLowerCase();
    nameOk = cfgName.split(/\s+/).filter((w) => w.length >= 2).some((w) => th.includes(w) || en.includes(w));
    if (!nameOk) reasons.push(`ชื่อผู้รับไม่ตรง (ร้าน: ${settings.matchReceiverName})`);
  }

  const hasLocal = configured.length > 0 || cfgName.length >= 2;
  // Fail closed: with no shop account configured at all, only Thunder's own
  // whitelist match can approve the slip.
  const ok = !(hasLocal && (!accountOk || !nameOk)) && thunderMatchedAccount !== null && (hasLocal || !!thunderMatchedAccount);
  if (!ok && !reasons.length) reasons.push("ยังไม่ได้ตั้งค่าบัญชีรับเงินของร้าน");
  return { ok, reasons, configuredAccounts: configured };
}

/** TrueWallet slip: receiver phone must be the shop's phone. */
export function checkTrueWalletReceiver(settings: any, raw: any, matchedAccount: any): { ok: boolean; reason?: string; shopPhone: string; maskedPhone: string } {
  const shopPhone = digits(settings?.truewalletPhone);
  const maskedPhone = String(raw?.receiver?.phone || "");
  if (shopPhone.length < 9) return { ok: false, reason: "ยังไม่ได้ตั้งค่าเบอร์ TrueWallet ของร้าน — กรุณาแจ้ง Admin", shopPhone, maskedPhone };
  const matched = digits(matchedAccount?.bankNumber);
  if (matched.length >= 9 && matched.slice(-9) === shopPhone.slice(-9)) return { ok: true, shopPhone, maskedPhone };
  const masked = digits(maskedPhone);
  if (masked.length >= 4 && masked.slice(-4) === shopPhone.slice(-4)) {
    const prefix = digits(maskedPhone.match(/^\D*(\d{1,3})/)?.[1] || "");
    if (prefix.length === 0 || prefix === shopPhone.slice(0, prefix.length)) return { ok: true, shopPhone, maskedPhone };
  }
  return { ok: false, reason: `เบอร์ TrueWallet ปลายทางไม่ตรง (สลิป: ${maskedPhone || "-"}, ร้าน: ${shopPhone})`, shopPhone, maskedPhone };
}

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { patchSettings } from "@/lib/db";
import { api, getAccessToken } from "@/lib/api";
import { toast } from "sonner";
import {
  Save, Plug, Loader2, Eye, EyeOff, Zap, Wallet,
  CheckCircle2, XCircle, KeyRound, Radio,
} from "lucide-react";


interface ProviderCreds {
  thunder: { apiKey: string; enabled: boolean };
  plernpay: { clientId: string; clientSecret: string; enabled: boolean };
}

const DEFAULT: ProviderCreds = {
  thunder: { apiKey: "", enabled: true },
  plernpay: { clientId: "", clientSecret: "", enabled: false },
};

type ProviderKey = keyof ProviderCreds;

const META: Record<ProviderKey, {
  name: string; tag: string; color: string; icon: typeof Zap;
  desc: string; docs?: string;
}> = {
  thunder: { name: "Thunder", tag: "ตรวจสลิปธนาคาร + TrueWallet (รูป)", color: "from-amber-500 to-orange-500", icon: Zap, desc: "API ตรวจสอบสลิปด้วยรูปภาพ พร้อม Whitelist บัญชี (บังคับตรวจปลายทาง)", docs: "https://document.thunder.in.th" },
  plernpay: { name: "PlernPay", tag: "Payment Gateway (สร้าง QR + auto verify)", color: "from-violet-500 to-fuchsia-500", icon: Wallet, desc: "สร้าง PromptPay QR ให้ลูกค้าสแกน — ระบบยืนยันการชำระอัตโนมัติผ่าน webhook" },
};

export default function AdminTopUpProviders() {
  const [creds, setCreds] = useState<ProviderCreds>(DEFAULT);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<ProviderKey | null>(null);
  const [show, setShow] = useState<Record<string, boolean>>({});
  const [results, setResults] = useState<Partial<Record<ProviderKey, { ok: boolean; message: string }>>>({});



  // api.ts attaches the session bearer token; this only checks we have one.
  const getIdToken = async (): Promise<string> => {
    const token = getAccessToken();
    if (!token) throw new Error("ต้องเข้าสู่ระบบก่อน");
    return token;
  };

  const saveConfig = async (next: ProviderCreds) => {
    const idToken = await getIdToken();
    // Persist only supported providers (thunder + plernpay). Clear legacy fields.
    const payload = {
      thunder: next.thunder,
      plernpay: next.plernpay,
      rdcw: { clientId: "", clientSecret: "", enabled: false },
      slip2go: { apiKey: "", enabled: false },
      truewallet: { apiUrl: "", enabled: false },
    };
    const { data, error } = await api.functions.invoke("topup-qr", {
      body: { action: "save_config", idToken, config: payload },
    });
    if (error) throw new Error(error.message);
    if (!data?.success) throw new Error(data?.error || "save failed");
    try {
      await patchSettings({
        slipProvider: "thunder",
        truewalletProvider: "thunder",
        topUp: { qrProvider: "plernpay" },
      });
    } catch (e) { console.warn("sync settings failed", e); }
    api.functions.invoke("verify-slip", { body: { action: "invalidate_cache", idToken } }).catch(() => {});
  };

  const reload = async () => {
    setLoading(true);
    try {
      const idToken = await getIdToken();
      const { data, error } = await api.functions.invoke("topup-qr", {
        body: { action: "load_config", idToken },
      });
      if (error) throw new Error(error.message);
      if (data?.success) {
        const d = (data.config || {}) as Partial<ProviderCreds>;
        setCreds({
          thunder: { ...DEFAULT.thunder, ...(d.thunder || {}), enabled: true },
          plernpay: { ...DEFAULT.plernpay, ...(d.plernpay || {}) },
        });
      } else {
        toast.warning("โหลดค่าไม่สำเร็จ: " + (data?.error || ""));
      }
    } catch (e: any) {
      toast.error("โหลดการตั้งค่าไม่สำเร็จ: " + (e?.message || e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { reload(); }, []);


  const update = <K extends ProviderKey>(k: K, patch: Partial<ProviderCreds[K]>) => {
    setCreds(prev => ({ ...prev, [k]: { ...prev[k], ...patch } }));
  };

  const toggleEnabled = (k: ProviderKey) => {
    // Thunder is always on (single slip verifier)
    if (k === "thunder") return;
    setCreds(prev => ({ ...prev, [k]: { ...prev[k], enabled: !prev[k].enabled } }));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveConfig(creds);
      toast.success("บันทึกค่า API Providers สำเร็จ");
      if (!creds.thunder.apiKey.trim()) toast.warning("ลบ Thunder API Key แล้ว — ระบบตรวจสลิปจะใช้งานไม่ได้จนกว่าจะใส่ Key ใหม่");
    } catch (e: any) {
      toast.error("บันทึกไม่สำเร็จ: " + (e?.message || e));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (provider: ProviderKey) => {
    setTesting(provider);
    setResults(prev => ({ ...prev, [provider]: undefined }));
    try {
      await saveConfig(creds);
      const idToken = await getIdToken();
      const { data, error } = await api.functions.invoke("topup-qr", {
        body: { action: "test_provider", provider, idToken },
      });
      if (error) throw new Error(error.message);
      const ok = !!data?.ok;
      const message = data?.message || (ok ? "OK" : "Failed");
      setResults(prev => ({ ...prev, [provider]: { ok, message } }));
      ok ? toast.success(`${META[provider].name}: ${message}`) : toast.error(`${META[provider].name}: ${message}`);
    } catch (e: any) {
      setResults(prev => ({ ...prev, [provider]: { ok: false, message: e?.message || String(e) } }));
      toast.error(e?.message || "เกิดข้อผิดพลาด");
    } finally {
      setTesting(null);
    }
  };

  if (loading) {
    return (
      <div className="glass-card flex items-center justify-center py-10">
        <Loader2 size={20} className="animate-spin text-muted-foreground" />
      </div>
    );
  }

  const renderField = (provider: ProviderKey, fieldKey: string, label: string, isSecret: boolean, value: string, onChange: (v: string) => void, placeholder?: string) => {
    const id = `${provider}-${fieldKey}`;
    const visible = show[id];
    return (
      <div>
        <label className="block text-[11px] font-semibold text-muted-foreground mb-1">{label}</label>
        <div className="relative">
          <input
            type={isSecret && !visible ? "password" : "text"}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder || label}
            className="input-glass w-full px-3 py-2 pr-9 text-xs font-mono"
            autoComplete="off"
          />
          {isSecret && (
            <button
              type="button"
              onClick={() => setShow(s => ({ ...s, [id]: !s[id] }))}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded text-muted-foreground hover:text-foreground"
              aria-label="toggle visibility"
            >
              {visible ? <EyeOff size={13} /> : <Eye size={13} />}
            </button>
          )}
        </div>
      </div>
    );
  };

  const cards: { key: ProviderKey; fields: React.ReactNode }[] = [
    {
      key: "thunder",
      fields: renderField("thunder", "apiKey", "API Key", true, creds.thunder.apiKey, (v) => update("thunder", { apiKey: v }), "Bearer token จาก Thunder dashboard"),
    },
    {
      key: "plernpay",
      fields: (
        <div className="space-y-2">
          {renderField("plernpay", "clientId", "Client ID", false, creds.plernpay.clientId, (v) => update("plernpay", { clientId: v }))}
          {renderField("plernpay", "clientSecret", "Client Secret", true, creds.plernpay.clientSecret, (v) => update("plernpay", { clientSecret: v }))}
        </div>
      ),
    },
  ];

  return (
    <div className="glass-card space-y-5 border-2 border-primary/20">
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h3 className="text-base font-bold text-foreground flex items-center gap-2">
            <KeyRound size={16} className="text-primary" /> API Providers — ตั้งค่า Credentials
          </h3>
          <p className="text-xs text-muted-foreground mt-1">
            ใช้เฉพาะ <strong className="text-amber-500">Thunder</strong> (ตรวจสลิป) และ <strong className="text-violet-500">PlernPay</strong> (Payment Gateway) — ระบบซองอั่งเปาใช้ tw-angpao ไม่ต้องตั้งค่า API
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={handleSave}
            disabled={saving}
            className="btn-primary px-4 py-2 text-xs flex items-center gap-1.5 disabled:opacity-50"
          >
            {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
            บันทึกทั้งหมด
          </button>
        </div>
      </div>




      <div className="flex items-center gap-2 p-2.5 rounded-xl bg-amber-500/5 border border-amber-500/20">
        <Radio size={13} className="text-amber-500 shrink-0" />
        <p className="text-[10px] text-muted-foreground">
          <strong className="text-amber-500">Thunder</strong>: ใช้สำหรับตรวจสลิปธนาคาร + TrueWallet ทั้งหมด (มีระบบตรวจปลายทางบังคับ)
          <br />
          <strong className="text-violet-500">PlernPay</strong>: ใช้สร้าง QR PromptPay อัตโนมัติ (ลูกค้าสแกน → เครดิตอัตโนมัติผ่าน webhook)
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {cards.map(({ key, fields }) => {
          const m = META[key];
          const Icon = m.icon;
          const result = results[key];
          const isThunder = key === "thunder";
          // Thunder has no on/off switch: an empty (cleared) key is what turns it off.
          const thunderCleared = isThunder && !creds.thunder.apiKey.trim();
          return (
            <motion.div
              key={key}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              className={`relative rounded-2xl border overflow-hidden transition-all ${creds[key].enabled ? "border-border/40 bg-card/80" : "border-border/20 bg-muted/20 opacity-75"}`}
            >
              <div className={`h-1 w-full bg-gradient-to-r ${m.color}`} />
              <div className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className={`w-9 h-9 rounded-xl bg-gradient-to-br ${m.color} flex items-center justify-center shrink-0 shadow-md`}>
                      <Icon size={16} className="text-white" />
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-sm font-bold text-foreground truncate flex items-center gap-1.5">
                        {m.name}
                        {thunderCleared ? (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-500 border border-amber-500/30">
                            ยังไม่ได้ตั้งค่า
                          </span>
                        ) : creds[key].enabled && (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500 border border-emerald-500/30">
                            {isThunder ? "บังคับใช้" : "กำลังใช้งาน"}
                          </span>
                        )}
                      </h4>
                      <p className="text-[10px] text-muted-foreground truncate">{m.tag}</p>
                    </div>
                  </div>
                  {!isThunder && (
                    <div className={`toggle-slider scale-75 ${creds[key].enabled ? "toggle-active" : ""}`} onClick={() => toggleEnabled(key)} />
                  )}
                </div>

                <p className="text-[10px] text-muted-foreground/80 leading-relaxed">{m.desc}</p>

                {fields}
                {thunderCleared && (
                  <p className="text-[10px] text-amber-500">ไม่มี API Key — เมื่อบันทึก การตรวจสลิปธนาคาร/TrueWallet จะปิดใช้งาน (รวมถึง Key สำรองใน env)</p>
                )}

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    onClick={() => handleTest(key)}
                    disabled={testing === key}
                    className="btn-glass px-3 py-1.5 text-[11px] flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {testing === key ? <Loader2 size={11} className="animate-spin" /> : <Plug size={11} />}
                    ทดสอบเชื่อมต่อ
                  </button>
                  {result && (
                    <span className={`text-[10px] flex items-center gap-1 truncate min-w-0 ${result.ok ? "text-emerald-500" : "text-destructive"}`}>
                      {result.ok ? <CheckCircle2 size={11} className="shrink-0" /> : <XCircle size={11} className="shrink-0" />}
                      <span className="truncate">{result.message}</span>
                    </span>
                  )}
                </div>
              </div>
            </motion.div>
          );
        })}
      </div>
    </div>
  );
}

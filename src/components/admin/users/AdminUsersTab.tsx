import { useState } from "react";
import { Search, Crown, Key, Timer, History } from "lucide-react";
import { UserRole, UserProfile, ROLE_HIERARCHY, ROLE_LABELS } from "@/contexts/AuthContext";
import { useSiteSettings } from "@/contexts/SiteSettingsContext";
import { api } from "@/lib/api";
import { adminLegacySpend, adminResetCooldown } from "@/lib/db";
import type { AuthUser } from "@/lib/auth";
import { toast } from "sonner";
import { logActivity } from "@/lib/activityLogger";
import type { AdminTabWithUsersProps, AdminUser } from "../shared/AdminTabProps";
import UsersTable from "./UsersTable";
import { ROLE_COLORS } from "@/lib/adminTables";
import { AdminPageHeader } from "../ui/AdminDataTable";

const ResetCooldownSection = ({ user, profile, users }: { user: AuthUser; profile: UserProfile; users: AdminUser[] }) => {
  const { settings } = useSiteSettings();
  const [search, setSearch] = useState("");
  const [userId, setUserId] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState<string>("all");
  const [resetting, setResetting] = useState(false);

  const products = (settings.products || []).filter(p => p.enabled && p.name);

  const handleReset = async () => {
    if (!userId) return;
    const targetUser = users.find(u => u.uid === userId);
    const productLabel = selectedProductId === "all" ? "ทั้งหมด" : products.find(p => p.id === selectedProductId)?.name || selectedProductId;
    if (!confirm(`รีเซ็ต Cooldown ${productLabel} ของ ${targetUser?.displayName || targetUser?.email}?`)) return;
    setResetting(true);
    try {
      const deleted = await adminResetCooldown(userId, selectedProductId === "all" ? undefined : selectedProductId);
      toast.success(`รีเซ็ต Cooldown ${productLabel} ของ ${targetUser?.displayName || targetUser?.email} สำเร็จ (ลบ ${deleted} รายการ)`);
      await logActivity(user, profile, "admin_reset_cooldown", `รีเซ็ต Cooldown ${productLabel} ของ ${targetUser?.displayName || targetUser?.email} (${deleted} รายการ)`);
      setUserId(""); setSearch(""); setSelectedProductId("all");
    } catch (err) { console.error(err); toast.error("ไม่สามารถรีเซ็ต Cooldown ได้"); }
    setResetting(false);
  };

  return (
    <div className="glass-card space-y-4">
      <h3 className="text-base font-bold text-foreground flex items-center gap-2"><Timer size={16} className="text-primary" /> รีเซ็ต Cooldown ผู้ใช้</h3>
      <p className="text-xs text-muted-foreground">ลบประวัติ Cooldown ของผู้ใช้ ทั้งหมดหรือเฉพาะสินค้าที่เลือก</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="relative">
          <label className="block text-xs text-muted-foreground mb-1">ค้นหาผู้ใช้</label>
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input type="text" value={search} onChange={(e) => { setSearch(e.target.value); setDropdownOpen(true); if (!e.target.value) setUserId(""); }} onFocus={() => setDropdownOpen(true)} className="input-glass w-full pl-9 pr-3 py-2.5 text-sm" placeholder="พิมพ์ชื่อหรืออีเมล..." />
          </div>
          {dropdownOpen && search && (
            <div className="absolute z-50 mt-1 w-full max-h-48 overflow-y-auto rounded-lg border border-border bg-popover shadow-lg">
              {users.filter(u => { const s = search.toLowerCase(); return (u.displayName?.toLowerCase().includes(s) || u.email?.toLowerCase().includes(s)); }).length === 0 ? (
                <div className="px-3 py-2 text-xs text-muted-foreground">ไม่พบผู้ใช้</div>
              ) : (
                users.filter(u => { const s = search.toLowerCase(); return (u.displayName?.toLowerCase().includes(s) || u.email?.toLowerCase().includes(s)); }).map(u => (
                  <button key={u.uid} onClick={() => { setUserId(u.uid); setSearch(u.displayName || u.email); setDropdownOpen(false); }} className="w-full text-left px-3 py-2 text-sm hover:bg-accent/50 transition-colors flex items-center justify-between">
                    <span className="truncate">{u.displayName || u.email}</span>
                    <span className="text-xs text-muted-foreground ml-2 shrink-0">{ROLE_LABELS[u.role]}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
        <div>
          <label className="block text-xs text-muted-foreground mb-1">สินค้า</label>
          <select value={selectedProductId} onChange={(e) => setSelectedProductId(e.target.value)} className="input-glass w-full px-3 py-2.5 text-sm">
            <option value="all">🔄 ทั้งหมด (รีเซ็ตทุกสินค้า)</option>
            {products.map(p => (
              <option key={p.id} value={p.id}>📦 {p.name}</option>
            ))}
          </select>
        </div>
      </div>
      <button
        disabled={resetting || !userId}
        onClick={handleReset}
        className="w-full btn-gradient py-2.5 text-sm flex items-center justify-center gap-2 disabled:opacity-50 rounded-xl font-medium"
      >
        <Timer size={14} /> {resetting ? "กำลังดำเนินการ..." : "รีเซ็ต Cooldown"}
      </button>
    </div>
  );
};

const LegacySpendSection = ({ user, profile, users }: { user: AuthUser; profile: UserProfile; users: AdminUser[] }) => {
  const [search, setSearch] = useState("");
  const [userId, setUserId] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const handleAdd = async () => {
    const value = Math.abs(parseFloat(amount));
    if (!userId || !value || isNaN(value)) { toast.error("กรุณาเลือกผู้ใช้และกรอกจำนวนเงิน"); return; }
    const target = users.find(u => u.uid === userId);
    if (!confirm(`บันทึกยอดสะสมย้อนหลัง ฿${value.toLocaleString()} ให้ ${target?.displayName || target?.email}?\n(ยอดนี้จะนับรวมเข้า VIP Tier และประวัติการเติมเงิน แต่ไม่เพิ่มเครดิตในกระเป๋า)`)) return;
    setSaving(true);
    try {
      const reason = note || "ย้ายข้อมูลจากระบบเดิม";
      // Server writes a walletTransactions "purchase" (VIP totalSpend) + a topUpHistory row
      await adminLegacySpend({ userId, amount: value, note: reason, actorName: profile?.displayName || profile?.email || "" });
      await logActivity(user, profile, "admin_legacy_spend", `เพิ่มยอดสะสมย้อนหลัง ฿${value.toLocaleString()} ให้ ${target?.displayName || target?.email} (${reason})`);
      toast.success(`เพิ่มยอดสะสม ฿${value.toLocaleString()} ให้ ${target?.displayName || target?.email} สำเร็จ`);
      setUserId(""); setSearch(""); setAmount(""); setNote("");
    } catch (err) { console.error(err); toast.error("ไม่สามารถบันทึกได้"); }
    finally { setSaving(false); }
  };

  return (
    <div className="glass-card space-y-4">
      <div>
        <h3 className="text-base font-bold text-foreground flex items-center gap-2"><History size={16} className="text-primary" /> เพิ่มยอดสะสมย้อนหลัง (ย้ายระบบ)</h3>
        <p className="text-xs text-muted-foreground mt-1">บันทึกยอดเติมเงิน/ใช้จ่ายสะสมจากระบบเดิม เพื่อให้ผู้ใช้ได้รับยศ VIP Tier ตามยอดสะสมเดิม <span className="text-amber-400">(ไม่เพิ่มเครดิตในกระเป๋า)</span></p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="relative">
          <label className="block text-xs text-muted-foreground mb-1">ค้นหาผู้ใช้</label>
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input type="text" value={search} onChange={(e) => { setSearch(e.target.value); setDropdownOpen(true); if (!e.target.value) setUserId(""); }} onFocus={() => setDropdownOpen(true)} className="input-glass w-full pl-9 pr-3 py-2.5 text-sm" placeholder="ชื่อ, อีเมล หรือ UID..." />
          </div>
          {dropdownOpen && search && (
            <div className="absolute z-50 mt-1 w-full max-h-48 overflow-y-auto rounded-lg border border-border bg-popover shadow-lg">
              {users.filter(u => { const s = search.toLowerCase(); return (u.displayName?.toLowerCase().includes(s) || u.email?.toLowerCase().includes(s) || u.uid?.toLowerCase().includes(s)); }).slice(0, 20).map(u => (
                <button key={u.uid} onClick={() => { setUserId(u.uid); setSearch(u.displayName || u.email); setDropdownOpen(false); }} className="w-full text-left px-3 py-2 text-sm hover:bg-accent/50 transition-colors flex items-center justify-between">
                  <span className="truncate">{u.displayName || u.email}</span>
                  <span className="text-xs text-muted-foreground ml-2 shrink-0">{u.email}</span>
                </button>
              ))}
              {users.filter(u => { const s = search.toLowerCase(); return (u.displayName?.toLowerCase().includes(s) || u.email?.toLowerCase().includes(s) || u.uid?.toLowerCase().includes(s)); }).length === 0 && (
                <div className="px-3 py-2 text-xs text-muted-foreground">ไม่พบผู้ใช้</div>
              )}
            </div>
          )}
        </div>
        <div>
          <label className="block text-xs text-muted-foreground mb-1">ยอดสะสม (฿)</label>
          <input type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value.replace("-", ""))} className="input-glass w-full px-3 py-2.5 text-sm" placeholder="เช่น 5000" />
        </div>
      </div>
      <div>
        <label className="block text-xs text-muted-foreground mb-1">หมายเหตุ (ไม่บังคับ)</label>
        <input type="text" value={note} onChange={(e) => setNote(e.target.value)} className="input-glass w-full px-3 py-2.5 text-sm" placeholder="เช่น ย้ายจากเว็บเก่า, ยอดสะสม Discord ฯลฯ" />
      </div>
      <button disabled={saving || !userId || !amount} onClick={handleAdd} className="w-full btn-gradient py-2.5 text-sm flex items-center justify-center gap-2 disabled:opacity-50 rounded-xl font-medium">
        <History size={14} /> {saving ? "กำลังบันทึก..." : "บันทึกยอดสะสมย้อนหลัง"}
      </button>
    </div>
  );
};

const AdminUsersTab = ({ user, profile, users, loadUsers, isOwner, isAdmin }: AdminTabWithUsersProps) => {
  const [roleFilter, setRoleFilter] = useState<string>("");
  const [resetPwUserSearch, setResetPwUserSearch] = useState("");
  const [resetPwUserId, setResetPwUserId] = useState("");
  const [resetPwDropdownOpen, setResetPwDropdownOpen] = useState(false);
  const [resetPwNewPassword, setResetPwNewPassword] = useState("");
  const [resettingPw, setResettingPw] = useState(false);

  const roleStats = ROLE_HIERARCHY.map((role) => ({ role, count: users.filter((u) => u.role === role).length }));

  return (
    <div className="space-y-6">
      <AdminPageHeader title="ผู้ใช้ & ยศ" description={`${users.length.toLocaleString()} ผู้ใช้ทั้งหมด · ค้นหา ดูเครดิต ปรับเครดิต เปลี่ยนยศ และแบน/ปลดแบน`} />

      {/* Role overview — tap a card to filter the table */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
        {roleStats.map((rs) => (
          <button key={rs.role} type="button" onClick={() => setRoleFilter(roleFilter === rs.role ? "" : rs.role)} aria-pressed={roleFilter === rs.role}
            className={`glass-card !p-3 text-center transition-all ${roleFilter === rs.role ? "ring-2 ring-primary" : ""}`}>
            <div className={`w-8 h-8 rounded-lg bg-gradient-to-br ${ROLE_COLORS[rs.role]} flex items-center justify-center mx-auto mb-1.5`}>
              <Crown size={12} className="text-white" />
            </div>
            <p className="text-[10px] text-muted-foreground">{ROLE_LABELS[rs.role as UserRole]?.replace(/[^\w\s\u0E00-\u0E7F]/g, '').trim()}</p>
            <p className="text-lg font-bold text-foreground">{rs.count}</p>
          </button>
        ))}
      </div>

      <UsersTable myUid={profile?.uid ?? user.uid} myRole={profile?.role ?? "user"} isOwner={isOwner} isAdmin={isAdmin} roleFilter={roleFilter} onUsersChanged={loadUsers} />

      {/* Password Reset */}
      <div className="glass-card space-y-4">
        <h3 className="text-base font-bold text-foreground flex items-center gap-2"><Key size={16} className="text-primary" /> ตั้งรหัสผ่านใหม่ให้ผู้ใช้</h3>
        <p className="text-xs text-muted-foreground">สำหรับกรณีที่ลูกค้าลืมรหัสผ่านและต้องการให้แอดมินตั้งรหัสใหม่ให้</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="relative">
            <label className="block text-xs text-muted-foreground mb-1">ค้นหาผู้ใช้</label>
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input type="text" value={resetPwUserSearch} onChange={(e) => { setResetPwUserSearch(e.target.value); setResetPwDropdownOpen(true); if (!e.target.value) setResetPwUserId(""); }} onFocus={() => setResetPwDropdownOpen(true)} className="input-glass w-full pl-9 pr-3 py-2.5 text-sm" placeholder="พิมพ์ชื่อหรืออีเมล..." />
            </div>
            {resetPwDropdownOpen && resetPwUserSearch && (
              <div className="absolute z-50 mt-1 w-full max-h-48 overflow-y-auto rounded-lg border border-border bg-popover shadow-lg">
                {users.filter(u => { const s = resetPwUserSearch.toLowerCase(); return (u.displayName?.toLowerCase().includes(s) || u.email?.toLowerCase().includes(s)); }).length === 0 ? (
                  <div className="px-3 py-2 text-xs text-muted-foreground">ไม่พบผู้ใช้</div>
                ) : (
                  users.filter(u => { const s = resetPwUserSearch.toLowerCase(); return (u.displayName?.toLowerCase().includes(s) || u.email?.toLowerCase().includes(s)); }).map(u => (
                    <button key={u.uid} onClick={() => { setResetPwUserId(u.uid); setResetPwUserSearch(u.displayName || u.email); setResetPwDropdownOpen(false); }} className="w-full text-left px-3 py-2 text-sm hover:bg-accent/50 transition-colors flex items-center justify-between">
                      <span className="truncate">{u.displayName || u.email}</span>
                      <span className="text-xs text-muted-foreground ml-2 shrink-0">{u.email}</span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
          <div>
            <label className="block text-xs text-muted-foreground mb-1">รหัสผ่านใหม่</label>
            <input type="text" value={resetPwNewPassword} onChange={(e) => setResetPwNewPassword(e.target.value)} className="input-glass w-full px-3 py-2.5 text-sm" placeholder="รหัสผ่านใหม่ (อย่างน้อย 6 ตัว)" />
          </div>
        </div>
        <button
          disabled={resettingPw || !resetPwUserId || !resetPwNewPassword || resetPwNewPassword.length < 6}
          onClick={async () => {
            if (!resetPwUserId || !resetPwNewPassword || resetPwNewPassword.length < 6) { toast.error("กรุณาเลือกผู้ใช้และกรอกรหัสผ่านอย่างน้อย 6 ตัว"); return; }
            const targetUser = users.find(u => u.uid === resetPwUserId);
            if (!confirm(`ตั้งรหัสผ่านใหม่ให้ ${targetUser?.displayName || targetUser?.email}?`)) return;
            setResettingPw(true);
            try {
              const { data, error } = await api.functions.invoke('admin-reset-password', { body: { uid: resetPwUserId, newPassword: resetPwNewPassword } });
              if (error) throw error;
              if (data?.success) {
                toast.success(`ตั้งรหัสผ่านใหม่ให้ ${targetUser?.displayName || targetUser?.email} สำเร็จ`);
                await logActivity(user, profile, "admin_reset_password", `ตั้งรหัสผ่านใหม่ให้ ${targetUser?.displayName || targetUser?.email}`);
                setResetPwUserId(""); setResetPwUserSearch(""); setResetPwNewPassword("");
              } else { toast.error(data?.error || "ไม่สามารถตั้งรหัสผ่านได้"); }
            } catch (err: any) { console.error(err); toast.error("ไม่สามารถตั้งรหัสผ่านได้: " + (err.message || "")); }
            setResettingPw(false);
          }}
          className="w-full btn-gradient py-2.5 text-sm flex items-center justify-center gap-2 disabled:opacity-50 rounded-xl font-medium"
        >
          <Key size={14} /> {resettingPw ? "กำลังดำเนินการ..." : "ตั้งรหัสผ่านใหม่"}
        </button>
      </div>

      {/* Reset Cooldown */}
      <ResetCooldownSection user={user} profile={profile} users={users} />

      {/* Legacy Spend Migration */}
      <LegacySpendSection user={user} profile={profile} users={users} />
    </div>
  );
};

export default AdminUsersTab;

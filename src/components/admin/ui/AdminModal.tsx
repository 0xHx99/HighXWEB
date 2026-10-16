// Modal used by the admin tables (credit adjust, ban, key edit, bulk upload…).
// Radix portals it to <body>, so it's safe inside the transformed page wrapper.
// While `busy`, it can't be dismissed and the confirm button shows progress.

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

interface Props {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  confirmLabel?: string;
  onConfirm?: () => void;
  confirmDisabled?: boolean;
  busy?: boolean;
  tone?: "primary" | "danger";
  wide?: boolean;
}

export function AdminModal({
  open, onClose, title, description, children, confirmLabel = "ยืนยัน", onConfirm, confirmDisabled, busy, tone = "primary", wide,
}: Props) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className={cn("glass-card !rounded-2xl max-h-[90vh] overflow-y-auto", wide ? "max-w-2xl" : "max-w-md")}>
        <DialogHeader>
          <DialogTitle className="text-lg">{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children && <div className="space-y-3">{children}</div>}
        {onConfirm && (
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} disabled={busy} className="btn-glass px-4 py-2 text-sm">ยกเลิก</button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={busy || confirmDisabled}
              className={cn(
                "px-4 py-2 text-sm rounded-xl font-medium inline-flex items-center gap-2 disabled:opacity-50",
                tone === "danger" ? "bg-destructive/20 text-destructive border border-destructive/40 hover:bg-destructive/30" : "btn-gradient",
              )}
            >
              {busy && <Loader2 size={14} className="animate-spin" />}
              {confirmLabel}
            </button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export const fieldLabel = "block text-xs font-medium text-muted-foreground mb-1";

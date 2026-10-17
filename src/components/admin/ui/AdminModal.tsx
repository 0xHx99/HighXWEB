// The admin's two overlay surfaces, both on the Radix dialog primitive (portaled
// to <body>, focus trapped, Escape/backdrop to close, page scroll locked):
//
//   • AdminModal  — centred dialog for short tasks (confirm, credit, ban, edit key…)
//   • AdminDrawer — full-height side panel for long forms (product, coupon editors)
//
// Both keep the title and the action buttons fixed and scroll only the body, so
// a growing form (pasted keys, validation messages) never moves the buttons.
// While `busy`, neither can be dismissed and the confirm button shows progress.

import type { ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";

interface BaseProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  confirmLabel?: string;
  /** Label of the dismiss button next to the confirm button. */
  cancelLabel?: string;
  onConfirm?: () => void;
  confirmDisabled?: boolean;
  busy?: boolean;
  tone?: "primary" | "danger";
  /** Extra footer content on the left (hints, counters). */
  footerNote?: ReactNode;
}

const OVERLAY =
  "admin-theme fixed inset-0 z-50 bg-black/70 backdrop-blur-sm duration-200 " +
  "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0";

function Footer({ onClose, onConfirm, confirmLabel = "ยืนยัน", cancelLabel = "ยกเลิก", confirmDisabled, busy, tone = "primary", footerNote }: BaseProps) {
  if (!onConfirm && !footerNote) return null;
  return (
    <div className="shrink-0 flex flex-wrap items-center justify-end gap-2 px-5 py-3.5 border-t border-border/40">
      {footerNote && <div className="mr-auto text-xs text-muted-foreground min-w-0">{footerNote}</div>}
      {onConfirm && (
        <>
          <button type="button" onClick={onClose} disabled={busy} className="btn-glass px-4 py-2 text-sm">{cancelLabel}</button>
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
        </>
      )}
    </div>
  );
}

function Header({ title, description, onClose, busy }: Pick<BaseProps, "title" | "description" | "onClose" | "busy">) {
  return (
    <div className="shrink-0 flex items-start gap-3 px-5 pt-5 pb-3">
      <div className="flex-1 min-w-0">
        <DialogPrimitive.Title className="text-lg font-semibold leading-tight text-foreground">{title}</DialogPrimitive.Title>
        {description
          ? <DialogPrimitive.Description className="text-sm text-muted-foreground mt-1">{description}</DialogPrimitive.Description>
          : <DialogPrimitive.Description className="sr-only">{typeof title === "string" ? title : "หน้าต่าง"}</DialogPrimitive.Description>}
      </div>
      <button type="button" onClick={onClose} disabled={busy} aria-label="ปิด" className="-mr-1 -mt-1 p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/40 disabled:opacity-40">
        <X size={16} />
      </button>
    </div>
  );
}

const PANEL = "glass-card !p-0 !rounded-2xl flex flex-col overflow-hidden text-foreground shadow-2xl focus:outline-none";

export function AdminModal(props: BaseProps & { wide?: boolean; size?: "sm" | "md" | "lg" | "xl" }) {
  const { open, onClose, busy, children, wide, size = wide ? "lg" : "sm" } = props;
  const width = { sm: "max-w-md", md: "max-w-xl", lg: "max-w-2xl", xl: "max-w-4xl" }[size];
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogPrimitive.Portal>
        {/* The overlay is the flex container that centres the panel. */}
        <DialogPrimitive.Overlay className={cn(OVERLAY, "flex items-center justify-center p-4 sm:p-6")}>
          <DialogPrimitive.Content
            className={cn(
              PANEL, width, "relative w-full max-h-full duration-200",
              "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95",
            )}
          >
            <Header {...props} />
            {children && <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 pb-4 space-y-3">{children}</div>}
            <Footer {...props} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Side panel: from the right on desktop, full screen on phones. */
export function AdminDrawer(props: BaseProps & { width?: "md" | "lg" | "xl" }) {
  const { open, onClose, busy, children, width = "lg" } = props;
  const w = { md: "sm:max-w-md", lg: "sm:max-w-2xl", xl: "sm:max-w-4xl" }[width];
  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={cn(OVERLAY, "flex justify-end")}>
          <DialogPrimitive.Content
            className={cn(
              PANEL, w, "!rounded-none sm:!rounded-l-2xl h-full w-full duration-300 ease-out",
              "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right",
            )}
          >
            <Header {...props} />
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-5 pb-6 space-y-4">{children}</div>
            <Footer {...props} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export const fieldLabel = "block text-xs font-medium text-muted-foreground mb-1";
export const fieldInput = "input-glass w-full px-3 py-2 text-sm";

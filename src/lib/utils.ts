import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Range slider track fill in percent, clamped to 0–100 (components/ui/range-slider.tsx). */
export function rangePercent(value: unknown, min: unknown = 0, max: unknown = 100): number {
  const lo = Number(min), hi = Number(max), v = Number(value);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(v) || hi <= lo) return 0;
  return Math.min(100, Math.max(0, ((v - lo) / (hi - lo)) * 100));
}

/** Get date key string (YYYY-MM-DD) in Thai timezone (Asia/Bangkok, UTC+7) */
export function toThaiDateKey(date?: Date | null): string {
  const d = date || new Date();
  // Use Intl to get Thai timezone parts
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(d); // returns YYYY-MM-DD
}

/** Get a Date object representing "today" in Thai timezone at midnight */
export function thaiNow(): Date {
  return new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Bangkok" }));
}

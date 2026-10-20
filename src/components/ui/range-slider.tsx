import { forwardRef, type CSSProperties, type InputHTMLAttributes, type ReactNode } from "react";
import { cn, rangePercent } from "@/lib/utils";

/**
 * Range slider: a native <input type="range"> (keyboard, screen readers and
 * `onChange(e)` behave exactly as before) with a filled track and a numeric
 * badge. Styles: src/styles/controls.css.
 *
 *   <RangeSlider min={0} max={100} value={v} onChange={(e) => set(+e.target.value)} display={`${v}%`} />
 *
 * `className` sizes the whole control (w-full, flex-1, w-40 …).
 */
export interface RangeSliderProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  /** Badge text; defaults to the value, rounded to the step's precision. */
  display?: ReactNode;
  /** Hide the badge where the value is shown elsewhere (e.g. a media seek bar). */
  showValue?: boolean;
  /** Classes for the <input> itself. */
  inputClassName?: string;
}

const decimals = (step: unknown) => {
  const s = String(step ?? "1");
  return s.includes(".") ? s.split(".")[1].length : 0;
};

export const RangeSlider = forwardRef<HTMLInputElement, RangeSliderProps>(
  ({ className, inputClassName, display, showValue = true, style, min = 0, max = 100, step, value, defaultValue, ...props }, ref) => {
    const current = value ?? defaultValue ?? min;
    const pct = rangePercent(current, min, max);
    const badge = display ?? Number(current).toFixed(decimals(step));
    return (
      <div className={cn("ui-range-field", className)}>
        <input
          ref={ref}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          defaultValue={defaultValue}
          className={cn("ui-range", inputClassName)}
          style={{ ...style, "--range-pct": `${pct}%` } as CSSProperties}
          {...props}
        />
        {showValue && <output className="ui-range-value" aria-hidden="true">{badge}</output>}
      </div>
    );
  },
);
RangeSlider.displayName = "RangeSlider";

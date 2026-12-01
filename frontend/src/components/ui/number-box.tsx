import { useEffect, useState } from "react";
import { FormField } from "@/components/ui/form-shell";

function rangeText(min: number | undefined, max: number | undefined): string {
  if (min !== undefined && max !== undefined) return `Between ${min} and ${max}`;
  if (min !== undefined) return `At least ${min}`;
  return `At most ${max}`;
}

/**
 * A number typed as text: blank means "automatic" when `nullable`, and a value
 * is only committed once it parses, so "-" or "1e" can be typed on the way.
 */
export function NumberBox({
  id,
  label,
  unit,
  value,
  onChange,
  nullable = false,
  placeholder,
  min,
  max,
  hint,
}: {
  id: string;
  label: string;
  unit?: string;
  value: number | null;
  onChange: (v: number | null) => void;
  nullable?: boolean;
  placeholder?: string;
  min?: number;
  max?: number;
  /** Quiet line under the box when there is no error. */
  hint?: string;
}) {
  const shown = value === null ? "" : String(Number(value.toPrecision(8)));
  const [draft, setDraft] = useState(shown);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setDraft(shown);
  }, [shown, focused]);
  const parsed = draft.trim() === "" ? null : Number(draft.replace("−", "-"));
  const bad =
    (draft.trim() === "" && !nullable) ||
    (parsed !== null && !Number.isFinite(parsed)) ||
    (parsed !== null && min !== undefined && parsed < min) ||
    (parsed !== null && max !== undefined && parsed > max);
  return (
    <div onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
      <FormField
        id={id}
        label={label}
        unit={unit}
        value={draft}
        placeholder={placeholder ?? (nullable ? "Auto" : undefined)}
        error={bad ? (draft.trim() === "" ? "Required" : parsed !== null && Number.isFinite(parsed) ? rangeText(min, max) : "Enter a number") : null}
        hint={hint}
        onChange={(text) => {
          setDraft(text);
          const v = text.trim() === "" ? null : Number(text.replace("−", "-"));
          if (v === null) {
            if (nullable) onChange(null);
            return;
          }
          if (Number.isFinite(v) && (min === undefined || v >= min) && (max === undefined || v <= max)) onChange(v);
        }}
      />
    </div>
  );
}

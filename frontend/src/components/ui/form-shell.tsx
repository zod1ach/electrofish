import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { Eraser, LockKeyhole, MoreHorizontal, Pencil, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { CHOICE_LABELS, paramHelp, typicalRangeOf } from "@/lib/shared-param-defs";
import { normaliseUnit, resolveUnit, toDisplay, typicalRangeHint, unitChoices, type TypicalRange } from "@/lib/input-units";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { InfoTip } from "@/components/ui/info-tip";
import { Menu, type MenuItemDef } from "@/components/ui/menu";
import { UnitPicker, useUnitText } from "@/components/ui/unit-picker";

/*
 * Shared chrome for the three model forms (HVAC, DC bipole, WMM).
 *
 *   FormShell     header (file name + model chip + actions) and the page body
 *   FormSection   one card: heading, optional help, optional header action
 *   FieldGrid     2 columns when the form is ≥ 640 px wide, 1 below
 *   FormField     label above a box with the unit inside it on the right
 *   Switch        a small on/off switch with its label on the left
 */

/* ────────────────────────────────────────────────────────────────────────────
 * @tag helpers
 *
 * Batch tags must match ^[a-z0-9_]+$ (see `batch_files.py`), so the file tag
 * has to as well — a batch derived from a file inherits its shape. The tag is
 * derived from the file name as the user types, but stays editable: the moment
 * it is edited by hand the derivation stops.
 * ──────────────────────────────────────────────────────────────────────────── */

export const TAG_PATTERN = /^[a-z0-9_]+$/;

/** "North Sea HVAC #2" -> "north_sea_hvac_2". Always matches TAG_PATTERN, or is "". */
export function slugifyTag(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 50);
}

/** Keystroke-level cleanup so the field can never hold an invalid character. */
export function sanitiseTagInput(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 50);
}

export function isValidTag(tag: string): boolean {
  return TAG_PATTERN.test(tag);
}

/** The message under the tag field, or null when the tag is fine. */
export function tagProblem(tag: string): string | null {
  if (!tag.trim()) return "A tag is required";
  if (!isValidTag(tag)) return "Use lowercase letters, numbers and underscores only";
  return null;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Labels
 *
 * `lib/shared-param-defs.ts` (the single source of truth, not owned here)
 * carries Title Case labels such as "Cable Radius". The interface is sentence
 * case, so labels are converted for display only — the stored definitions and
 * the batch API keep their own spelling.
 * ──────────────────────────────────────────────────────────────────────────── */

/** Display names for keys whose stored label is not a readable phrase. */
const LABEL_OVERRIDES: Record<string, string> = {
  B_earth_X: "Bx",
  B_earth_Y: "By",
  B_earth_Z: "Bz",
  B_EARTH_X: "Earth Bx",
  B_EARTH_Y: "Earth By",
  B_EARTH_Z: "Earth Bz",
  wmm_date: "WMM date",
  lat: "Latitude",
  lng: "Longitude",
  lon: "Longitude",
};

/** "Conductor Lay Length" -> "Conductor lay length"; acronyms ("DPI", "WMM") and symbols are kept. */
export function displayLabel(label: string, key?: string): string {
  if (key && LABEL_OVERRIDES[key]) return LABEL_OVERRIDES[key];
  const text = (label || key || "").replace(/_/g, " ").trim();
  if (LABEL_OVERRIDES[text]) return LABEL_OVERRIDES[text];
  return text
    .split(/\s+/)
    .map((word, i) => (i > 0 && /^\(?[A-Z][a-z]+\)?:?$/.test(word) ? word.toLowerCase() : word))
    .join(" ");
}

/* ────────────────────────────────────────────────────────────────────────────
 * Measuring a container (layout rules measure containers, never the viewport)
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * Width of an element, kept current with a ResizeObserver. Returns a callback
 * ref to attach and the last measured content width (0 before the first
 * measurement).
 */
export function useMeasuredWidth<T extends HTMLElement>() {
  const [node, setNode] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!node) return;
    setWidth(node.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (typeof w === "number") setWidth(w);
    });
    ro.observe(node);
    return () => ro.disconnect();
  }, [node]);
  return [setNode, width] as const;
}

/** Below this form width the field grid drops to one column. */
const TWO_COLUMN_MIN = 640;

const FormLayoutContext = createContext<{ wide: boolean }>({ wide: true });

/** For screens that are not a FormShell (the batch wizard) but use FieldGrid. */
export function FormLayoutProvider({ wide, children }: { wide: boolean; children: ReactNode }) {
  return <FormLayoutContext.Provider value={{ wide }}>{children}</FormLayoutContext.Provider>;
}

/** Whether the form around a component is wide enough for two columns. */
export function useFormLayout(): { wide: boolean } {
  return useContext(FormLayoutContext);
}

/** True when a measured width is wide enough for two field columns. */
export function isWideForm(width: number): boolean {
  return width === 0 || width >= TWO_COLUMN_MIN;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Form shell
 * ──────────────────────────────────────────────────────────────────────────── */

interface FormShellProps {
  /** The file name (or a "New …" placeholder). Truncates; full text in `title`. */
  title: string;
  /** Model chip next to the title, e.g. "HVAC" or "WMM grid". */
  chip?: string;
  /** Second header line: tag, save status. */
  meta?: ReactNode;
  /** Right-aligned header actions (Discard / Save / Edit). */
  actions?: ReactNode;
  onClose: () => void;
  closeLabel: string;
  children: ReactNode;
}

export function FormShell({ title, chip, meta, actions, onClose, closeLabel, children }: FormShellProps) {
  const [ref, width] = useMeasuredWidth<HTMLDivElement>();
  const wide = isWideForm(width);

  return (
    <FormLayoutContext.Provider value={{ wide }}>
      <div ref={ref} className="w-full min-w-0 max-w-[880px] pb-16">
        {/* Not sticky on purpose: a header pinned over scrolled fields would
          * sit on top of them, and nothing may overlap content. */}
        <header className="mb-4 flex min-w-0 items-start gap-3 border-b border-rule pb-3 pt-1">
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="ui-title min-w-0" title={title}>
                {title}
              </h2>
              {chip && (
                <span className="ui-chip" title={chip} data-tip="The kind of model this file holds. It decides which analyses can use it.">
                  {chip}
                </span>
              )}
            </div>
            {meta && <div className="mt-0.5 flex h-4 min-w-0 items-center gap-2 text-meta text-ink-3">{meta}</div>}
          </div>
          <div className="flex shrink-0 items-center gap-2 pt-px">
            {actions}
            <CloseFormButton onClick={onClose} label={closeLabel} />
          </div>
        </header>
        <div className="flex flex-col gap-4">{children}</div>
      </div>
    </FormLayoutContext.Provider>
  );
}

/** One card of a form: heading, optional help, optional header action. */
export function FormSection({
  title,
  help,
  action,
  children,
  className,
}: {
  title: string;
  help?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("ui-card min-w-0 p-4", className)}>
      <div className={cn("flex min-w-0 items-start justify-between gap-3", children != null && "mb-3")}>
        <div className="min-w-0">
          <h3 className="ui-heading" title={title}>
            {title}
          </h3>
          {help && <p className="ui-help mt-0.5 max-w-[64ch]">{help}</p>}
        </div>
        {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** Field grid: two columns when the form is wide enough, one otherwise. */
export function FieldGrid({ children, className }: { children: ReactNode; className?: string }) {
  const { wide } = useContext(FormLayoutContext);
  return (
    <div className={cn("grid min-w-0 gap-x-4 gap-y-3", wide ? "grid-cols-2" : "grid-cols-1", className)}>
      {children}
    </div>
  );
}

/* ────────────────────────────────────────────────────────────────────────────
 * Field
 * ──────────────────────────────────────────────────────────────────────────── */

export interface FormFieldProps {
  id: string;
  label: string;
  /** Longer explanation, opened from the info button next to the label. */
  description?: string;
  unit?: string;
  value: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  /** Show the value as plain text (a locked or view-only form). */
  readOnly?: boolean;
  /** Validation message under the box; also marks the box invalid. */
  error?: string | null;
  /** Mark the field as optional next to its label. */
  optional?: boolean;
  /** Plex Mono for numbers and tags (default true). */
  mono?: boolean;
  /** Fixed text inside the box on the left (e.g. "@"). */
  prefix?: string;
  inputMode?: "decimal" | "numeric" | "text";
  /** Quiet line under the box when there is no error. */
  hint?: string;
  autoFocus?: boolean;
  className?: string;
  /** Hover help on the box, for a field with no info button. */
  tip?: string;
  /**
   * Units the value may be typed in. With more than one and `onUnitChange`,
   * the unit inside the box becomes a picker; `unit` is the one chosen.
   */
  unitChoices?: readonly string[];
  onUnitChange?: (unit: string) => void;
  /** `caution`: the hint is a warning that does not block saving. */
  hintTone?: "quiet" | "caution";
}

export function FormField({
  id,
  label,
  description,
  unit,
  value,
  onChange,
  placeholder,
  readOnly = false,
  error,
  optional = false,
  mono = true,
  prefix,
  inputMode = "decimal",
  hint,
  autoFocus,
  className,
  tip,
  unitChoices,
  onUnitChange,
  hintTone = "quiet",
}: FormFieldProps) {
  const tooltip = unit ? `${label} (${unit})` : label;
  const canPickUnit = !!unit && !!onUnitChange && (unitChoices?.length ?? 0) > 1;
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;

  return (
    <div className={cn("ui-field", className)}>
      <div className="flex min-h-4 min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          {readOnly ? (
            <span id={`${id}-label`} className="ui-label min-w-0" title={tooltip}>
              {label}
            </span>
          ) : (
            <label htmlFor={id} className="ui-label min-w-0" title={tooltip}>
              {label}
            </label>
          )}
          {description && <InfoTip label={label} unit={unit} text={description} />}
        </div>
        {optional && !readOnly && <span className="shrink-0 text-meta text-ink-3">Optional</span>}
      </div>

      {readOnly ? (
        <div
          aria-labelledby={`${id}-label`}
          className="flex h-8 min-w-0 items-center gap-1.5 text-body text-ink"
        >
          <span className={cn("min-w-0 truncate", mono && "ui-num")} title={value ? `${prefix ?? ""}${value}` : undefined}>
            {value ? `${prefix ?? ""}${value}` : <span className="text-ink-3">—</span>}
          </span>
          {unit && value && <span className="ui-unit">{unit}</span>}
        </div>
      ) : (
        <div
          className={cn(
            "flex h-8 min-w-0 items-center rounded-md border bg-sunken",
            "focus-within:ring-2 focus-within:ring-signal/70 focus-within:ring-offset-2 focus-within:ring-offset-abyss",
            error ? "border-alert/70" : "border-rule hover:border-rule-strong focus-within:border-ink-3",
          )}
        >
          {prefix && <span className="ui-unit pl-2.5" aria-hidden="true">{prefix}</span>}
          <input
            id={id}
            type="text"
            value={value}
            onChange={(e) => onChange?.(e.target.value)}
            placeholder={placeholder}
            inputMode={inputMode}
            autoFocus={autoFocus}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            title={value.length > 18 ? value : undefined}
            data-tip={tip}
            className={cn(
              "h-full w-full min-w-0 flex-1 bg-transparent text-body text-ink outline-none",
              "placeholder:text-ink-3 focus-visible:shadow-none",
              prefix ? "pl-1 pr-2.5" : "px-2.5",
              unit && "pr-1.5",
              mono && "ui-num",
            )}
          />
          {canPickUnit ? (
            <UnitPicker unit={unit!} choices={unitChoices!} onChange={onUnitChange!} className="mr-1" />
          ) : (
            unit && <span className="ui-unit shrink-0 pr-2.5">{unit}</span>
          )}
        </div>
      )}

      {error ? (
        <span id={`${id}-error`} className="text-meta text-alert">
          {error}
        </span>
      ) : hint && !readOnly ? (
        <span id={`${id}-hint`} className={cn("ui-help", hintTone === "caution" && "text-caution")}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}

/* ────────────────────────────────────────────────────────────────────────────
 * Switch
 * ──────────────────────────────────────────────────────────────────────────── */

export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
  title,
  tip,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
  title?: string;
  /** Hover help: what turning the switch on does. */
  tip?: string;
}) {
  return (
    <label className={cn("inline-flex shrink-0 items-center gap-2", disabled ? "cursor-default" : "cursor-pointer")} title={title} data-tip={tip}>
      <span className={cn("whitespace-nowrap text-label", disabled ? "text-ink-3" : "text-ink-2")}>{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border",
          checked ? "border-signal bg-signal" : "border-rule-strong bg-sunken",
          "disabled:cursor-default disabled:opacity-60",
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "h-3.5 w-3.5 rounded-full transition-transform duration-150 ease-out",
            checked ? "translate-x-[18px] bg-signal-ink" : "translate-x-0.5 bg-ink-3",
          )}
        />
      </button>
    </label>
  );
}

/* ────────────────────────────────────────────────────────────────────────────
 * Name + @tag pair
 * ──────────────────────────────────────────────────────────────────────────── */

interface NameTagFieldsProps {
  name: string;
  tag: string;
  onNameChange: (name: string) => void;
  onTagChange: (tag: string) => void;
  /** Locked or view-only: show the values as text. */
  disabled?: boolean;
  /** Show messages (set once the user has tried to save). */
  showErrors?: boolean;
  namePlaceholder?: string;
  idPrefix: string;
}

export function NameTagFields({
  name,
  tag,
  onNameChange,
  onTagChange,
  disabled,
  showErrors,
  namePlaceholder = "For example, North Sea Cable",
  idPrefix,
}: NameTagFieldsProps) {
  const nameBad = !!showErrors && !name.trim();
  const problem = tagProblem(tag);
  const tagBad = !!showErrors && !!problem;

  return (
    <FieldGrid>
      <FormField
        id={`${idPrefix}-name`}
        label="File name"
        value={name}
        onChange={onNameChange}
        readOnly={disabled}
        placeholder={namePlaceholder}
        mono={false}
        inputMode="text"
        error={nameBad ? "A file name is required" : null}
      />
      <FormField
        id={`${idPrefix}-tag`}
        label="Tag"
        description="A short name for this file in lowercase letters, numbers and underscores. Batches and runs refer to the file by it."
        value={tag}
        onChange={(v) => onTagChange(sanitiseTagInput(v))}
        readOnly={disabled}
        placeholder="shortname"
        prefix="@"
        inputMode="text"
        error={tagBad ? problem : null}
        hint="Used to reference this file"
      />
    </FieldGrid>
  );
}

/* ────────────────────────────────────────────────────────────────────────────
 * Header actions
 *
 * View-only: nothing. Locked (an existing file): Edit. Editing: a "more"
 * menu (stop editing, clear all fields), Discard (back to the last saved
 * state) and Save.
 * ──────────────────────────────────────────────────────────────────────────── */

export function FormActions({
  readOnly,
  locked,
  isExisting,
  hasChanges,
  isSaving,
  onEdit,
  onLock,
  onDiscard,
  onSave,
  onClear,
}: {
  readOnly: boolean;
  locked: boolean;
  isExisting: boolean;
  hasChanges: boolean;
  isSaving: boolean;
  onEdit: () => void;
  onLock: () => void;
  onDiscard: () => void;
  onSave: () => void;
  onClear: () => void;
}) {
  if (readOnly) return null;
  if (locked) {
    return (
      <button type="button" onClick={onEdit} className="ui-btn ui-btn-secondary" data-tip="Unlock this file to change its values. Runs already made keep the values they used.">
        <Pencil className="h-4 w-4" aria-hidden="true" />
        Edit
      </button>
    );
  }
  const more: MenuItemDef[] = [
    ...(isExisting ? [{ label: "Stop editing", icon: LockKeyhole, onSelect: onLock, tip: "Lock the file again so its values cannot be changed by accident" }] : []),
    {
      label: "Clear all fields",
      icon: Eraser,
      onSelect: onClear,
      tone: "danger" as const,
      tip: "Empty every field in the form. Nothing is saved until you press Save.",
    },
  ];
  return (
    <>
      <Menu label="More actions" icon={MoreHorizontal} iconOnly items={more} tip="Lock the file again, or clear every field" />
      <button
        type="button"
        onClick={onDiscard}
        disabled={!hasChanges || isSaving}
        className="ui-btn ui-btn-ghost"
        data-tip="Throw away your edits and go back to the last saved values"
      >
        Discard
      </button>
      <button
        type="button"
        onClick={onSave}
        disabled={isSaving}
        className="ui-btn ui-btn-primary"
        data-tip="Save the file's values. Runs already made keep the values they used."
      >
        Save
      </button>
    </>
  );
}

/* ────────────────────────────────────────────────────────────────────────────
 * Close button + discard guard
 *
 * Closing is an explicit act: the X, which asks first when there are unsaved
 * changes. An outside click never closes a form, so edits are not silently
 * thrown away.
 * ──────────────────────────────────────────────────────────────────────────── */

export function CloseFormButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} data-tip="Close this form. You are asked first if there are unsaved changes." className="ui-icon-btn h-8 w-8">
      <X className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}

/**
 * Wraps `onClose` so that closing with unsaved changes asks first.
 * Returns the guarded close handler and the dialog element to render.
 */
export function useDiscardGuard(hasChanges: boolean, onClose?: () => void) {
  const [asking, setAsking] = useState(false);

  const requestClose = useCallback(() => {
    if (hasChanges) {
      setAsking(true);
      return;
    }
    onClose?.();
  }, [hasChanges, onClose]);

  const dialog = (
    <ConfirmDialog
      open={asking}
      mode="standard"
      title="Discard changes?"
      tone="danger"
      message="This file has unsaved edits. Closing now throws them away."
      confirmLabel="Discard"
      cancelLabel="Keep editing"
      onClose={() => setAsking(false)}
      onConfirm={() => {
        setAsking(false);
        onClose?.();
      }}
    />
  );

  return { requestClose, discardDialog: dialog };
}

/**
 * Remount-based "Discard": the form body is keyed on a generation counter and
 * seeded from the last saved snapshot, so Discard restores every piece of
 * state (including the map) exactly as it was saved.
 */
export function useFormSeed<T>(initial: T | undefined) {
  const [seed, setSeed] = useState<T | undefined>(initial);
  const [generation, setGeneration] = useState(0);
  const discard = useCallback(() => setGeneration((g) => g + 1), []);
  return { seed, setSeed, generation, discard };
}

/* ────────────────────────────────────────────────────────────────────────────
 * Parameter field: a FormField with the model forms' validation rules.
 *
 * Numbers must parse; dates must read DD/MM/YYYY. A field is flagged live as
 * soon as its text is malformed, and flagged as "Required" only once the user
 * has tried to save (`required` is then true for every empty required key).
 * ──────────────────────────────────────────────────────────────────────────── */

export const DATE_UNIT = "DD/MM/YYYY";

export interface ParamFieldDef {
  key: string;
  label: string;
  unit: string;
  default: number | string;
  optional?: boolean;
  type?: "number" | "text";
  /** Fixed set of values: drawn as a segmented control. */
  choices?: readonly (number | string)[];
  /** "toggle": a yes/no switch stored as "true" / "false". */
  kind?: "toggle";
  /** What the parameter is, for its info button (else `paramHelp(key)`). */
  help?: string;
  /** Usual values, in the stored unit (else `TYPICAL_RANGES[key]`). */
  typical?: TypicalRange;
}

/* ────────────────────────────────────────────────────────────────────────────
 * Choice field — a labelled segmented control for a parameter with a fixed set
 * of values (frequency 50 | 60 Hz, DC cable configuration).
 * ──────────────────────────────────────────────────────────────────────────── */

/** Hover help for each value of a segmented choice. */
const CHOICE_TIPS: Record<string, string> = {
  "50": "Use 50 Hz for grids in Europe, Africa, Australia and most of Asia",
  "60": "Use 60 Hz for grids in North America and parts of South America and Asia",
  bipole: "Two cables carrying the current out and back, so their fields largely cancel at a distance",
  monopole: "One cable, with the current returning through the sea or an electrode. Gives the strongest field.",
  monopole_return: "A main cable with a separate return cable carrying the current back",
  opposite: "The second circuit mirrors the first, so the two positive poles are the outermost cables",
  same: "The second circuit repeats the pole order of the first",
};

export function ChoiceField({
  id,
  label,
  description,
  value,
  choices,
  choiceLabel,
  onChange,
  readOnly = false,
  error,
}: {
  id: string;
  label: string;
  description?: string;
  value: string;
  choices: readonly (number | string)[];
  choiceLabel: (choice: string) => string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  error?: string | null;
}) {
  /* "50" and "50.0" are the same frequency; strings must match exactly. */
  const current = choices
    .map(String)
    .find((c) => c === value || (value.trim() !== "" && !isNaN(Number(c)) && Number(c) === Number(value)));
  return (
    <div className="ui-field">
      <div className="flex min-h-4 min-w-0 items-center gap-1">
        <span id={`${id}-label`} className="ui-label min-w-0" title={label}>
          {label}
        </span>
        {description && <InfoTip label={label} text={description} />}
      </div>
      {readOnly ? (
        <div aria-labelledby={`${id}-label`} className="flex h-8 min-w-0 items-center text-body text-ink">
          <span className="min-w-0 truncate" title={current ? choiceLabel(current) : value}>
            {current ? choiceLabel(current) : value || <span className="text-ink-3">—</span>}
          </span>
        </div>
      ) : (
        <div
          role="radiogroup"
          aria-labelledby={`${id}-label`}
          aria-invalid={error ? true : undefined}
          className={cn("ui-segmented h-8 self-start", error && "border-alert/70")}
        >
          {choices.map((choice) => {
            const key = String(choice);
            const on = key === current;
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={on}
                aria-pressed={on}
                onClick={() => onChange(key)}
                data-tip={CHOICE_TIPS[key]}
                className="ui-segment h-7"
              >
                {choiceLabel(key)}
              </button>
            );
          })}
        </div>
      )}
      {error && !readOnly ? <span className="text-meta text-alert">{error}</span> : null}
    </div>
  );
}

export function paramKind(param: ParamFieldDef): "number" | "date" | "text" {
  if (param.unit === DATE_UNIT) return "date";
  return param.type === "text" ? "text" : "number";
}

export function ParamField({
  idPrefix,
  param,
  value,
  onChange,
  readOnly,
  flagged,
  description,
  displayUnit,
  onUnitChange,
}: {
  idPrefix: string;
  param: ParamFieldDef;
  /** `undefined` when the stored file has no value for this key. */
  value: string | undefined;
  /** Receives the value in the stored unit, whatever unit it was typed in. */
  onChange: (value: string) => void;
  readOnly?: boolean;
  /** The save attempt found this key empty or malformed. */
  flagged?: boolean;
  description?: string;
  /** The unit the value is shown and typed in (else the stored unit). */
  displayUnit?: string;
  /** The unit chosen, or "" when it is the stored unit (nothing to remember). */
  onUnitChange?: (unit: string) => void;
}) {
  const kind = paramKind(param);
  /* A key missing from the stored file (e.g. armour values on a file saved
   * as non-magnetic) is simply empty, not malformed. */
  const text = value ?? "";
  const help = description ?? param.help ?? paramHelp(param.key);
  const choices = kind === "number" && !param.choices ? unitChoices(param.unit, param.key) : [];
  const shownUnit = resolveUnit(displayUnit, param.unit, choices);
  const [shown, setShown] = useUnitText(text, param.unit, shownUnit, onChange);

  if (param.choices) {
    const known = param.choices.some((c) => String(c) === text || (text.trim() !== "" && Number(c) === Number(text)));
    return (
      <ChoiceField
        id={`${idPrefix}-${param.key}`}
        label={displayLabel(param.label, param.key)}
        description={help}
        value={text}
        choices={param.choices}
        choiceLabel={(choice) => CHOICE_LABELS[choice] ?? choice}
        onChange={onChange}
        readOnly={readOnly}
        error={
          readOnly
            ? null
            : !known && (flagged || text.trim() !== "")
              ? `Choose ${param.choices.map((c) => CHOICE_LABELS[String(c)] ?? String(c)).join(" or ")}`
              : null
        }
      />
    );
  }
  const isValid =
    kind === "date"
      ? text === "" || /^\d{2}\/\d{2}\/\d{4}$/.test(text)
      : kind === "number"
        ? text === "" || !isNaN(Number(text))
        : true;
  const malformed = kind === "date" ? "Use DD/MM/YYYY" : "Enter a number";
  const error = !isValid ? malformed : flagged ? (text.trim() ? malformed : "Required") : null;
  const isDate = kind === "date";
  const typical =
    kind === "number" ? typicalRangeHint(text, typicalRangeOf(param), param.unit, shownUnit) : null;

  return (
    <FormField
      id={`${idPrefix}-${param.key}`}
      label={displayLabel(param.label, param.key)}
      description={
        help ?? (isDate && param.optional ? "DD/MM/YYYY. Leave blank to let the calculation choose the date." : undefined)
      }
      unit={isDate ? undefined : shownUnit || undefined}
      value={shown}
      onChange={setShown}
      readOnly={readOnly}
      optional={param.optional}
      placeholder={isDate ? DATE_UNIT : toDisplay(String(param.default), param.unit, shownUnit)}
      inputMode={kind === "number" ? "decimal" : "text"}
      error={readOnly ? null : error}
      unitChoices={choices}
      onUnitChange={onUnitChange && ((unit) => onUnitChange(unit === normaliseUnit(param.unit) ? "" : unit))}
      hint={typical?.message}
      hintTone={typical?.tone === "outside" ? "caution" : "quiet"}
    />
  );
}

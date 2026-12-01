import { useState, useCallback, useEffect, useMemo } from "react";
import { UnsavedChanges } from "@/components/ui/unsaved-changes";
import { CableDiagramView } from "@/components/ui/cable-diagram";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Select, type SelectItemDef } from "@/components/ui/select";
import {
  FieldGrid,
  FormActions,
  FormSection,
  FormShell,
  NameTagFields,
  ParamField,
  Switch,
  isValidTag,
  slugifyTag,
  useDiscardGuard,
  useFormSeed,
} from "@/components/ui/form-shell";
import {
  BURIAL_KEYS,
  HVAC_CORE_PARAMS,
  HVAC_MAGNETIC_PARAMS,
  HVAC_PRESETS,
  hvacPresetValues,
  isNumericParam,
  matchingHvacPreset,
  type HvacPreset,
  type ParamDef,
} from "@/lib/shared-param-defs";
import { sameUnits, withUnit } from "@/lib/input-units";

/* ── Parameter definitions (from shared source) ── */
type Param = ParamDef;
const coreParams = HVAC_CORE_PARAMS as unknown as Param[];
const magneticParams = HVAC_MAGNETIC_PARAMS as unknown as Param[];
const allParams = [...coreParams, ...magneticParams];
/** The cable grid: everything except the installation (burial) keys. */
const cableParams = coreParams.filter((p) => !BURIAL_KEYS.includes(p.key));
const burialDepthParam = coreParams.find((p) => p.key === "burial_depth")!;
const waterDepthParam = coreParams.find((p) => p.key === "water_depth")!;

/** The "Start from" choices: each preset, and "Custom" for any other values. */
const CUSTOM = "custom";
const PRESET_ITEMS: SelectItemDef[] = [
  ...HVAC_PRESETS.map((p) => ({ value: p.id, label: p.label, description: p.description })),
  { value: CUSTOM, label: "Custom", description: "Values that match none of the cables above.", disabled: true },
];

interface HvacFileSnapshot {
  name: string;
  tag: string;
  magnetic: boolean;
  values: Record<string, string>;
  /** The unit each value is shown in, by key, when not the stored unit. */
  units?: Record<string, string>;
}

/* ── Main form ── */
interface HvacFormProps {
  onClose?: () => void;
  /** Reports unsaved-edit state so the workspace can guard navigation. */
  onDirtyChange?: (dirty: boolean) => void;
  onSave?: (data: {
    name: string;
    tag: string;
    magnetic: boolean;
    values: Record<string, string>;
    units: Record<string, string>;
  }) => Promise<void> | void;
  existingFile?: HvacFileSnapshot;
  /** View-only mode — no editing at all. */
  readOnly?: boolean;
}

/**
 * HVAC cable model form. The body is keyed on a "generation" so Discard can
 * restore the last saved snapshot by remounting it (see `useFormSeed`).
 */
export function HvacForm(props: HvacFormProps) {
  const { seed, setSeed, generation, discard } = useFormSeed(props.existingFile);
  return (
    <HvacFormBody
      key={generation}
      {...props}
      seed={seed}
      isExisting={!!props.existingFile}
      onSnapshot={setSeed}
      onDiscard={discard}
    />
  );
}

interface HvacFormBodyProps extends HvacFormProps {
  seed?: HvacFileSnapshot;
  isExisting: boolean;
  onSnapshot: (saved: HvacFileSnapshot) => void;
  onDiscard: () => void;
}

function HvacFormBody({
  onClose,
  onDirtyChange,
  onSave,
  seed,
  isExisting,
  onSnapshot,
  onDiscard,
  readOnly = false,
}: HvacFormBodyProps) {
  const [locked, setLocked] = useState(isExisting || readOnly);
  const [magnetic, setMagnetic] = useState(seed?.magnetic ?? false);
  const [fileName, setFileName] = useState(seed?.name ?? "");
  const [fileTag, setFileTag] = useState(seed?.tag ?? "");
  /* The tag follows the name until the user edits it by hand. */
  const [tagTouched, setTagTouched] = useState(!!seed?.tag);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [triedSave, setTriedSave] = useState(false);

  const defaultValues = useMemo(() => {
    if (seed?.values) return { ...seed.values };
    const init: Record<string, string> = {};
    allParams.forEach((p) => { init[p.key] = String(p.default); });
    return init;
    // Mount-once seed for the uncontrolled form state below. Re-running it
    // when `seed` changes would throw away whatever the user has typed since,
    // so the empty deps array is the point (Discard remounts instead).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [values, setValues] = useState<Record<string, string>>(() => ({ ...defaultValues }));
  /* Display units only: `values` always hold the stored unit. */
  const [units, setUnits] = useState<Record<string, string>>(() => ({ ...seed?.units }));
  const [savedState, setSavedState] = useState<HvacFileSnapshot>(() => ({
    name: seed?.name ?? "",
    tag: seed?.tag ?? "",
    magnetic: seed?.magnetic ?? false,
    values: { ...defaultValues },
    units: { ...seed?.units },
  }));

  const updateValue = useCallback((key: string, val: string) => {
    setValues((prev) => ({ ...prev, [key]: val }));
  }, []);

  const updateUnit = useCallback((key: string, unit: string) => {
    setUnits((prev) => withUnit(prev, key, unit));
  }, []);

  /* Older files have no burial keys: treat them as not buried. */
  const buried = values.buried === "true";
  const setBuried = useCallback((next: boolean) => {
    setValues((prev) => ({
      ...prev,
      buried: next ? "true" : "false",
      burial_depth: next && !prev.burial_depth?.trim() ? String(burialDepthParam.default) : prev.burial_depth ?? "",
    }));
  }, []);

  /* The starting cable the values equal, if any, and a choice waiting for a yes. */
  const currentPreset = useMemo(() => matchingHvacPreset(values, magnetic), [values, magnetic]);
  const [pendingPreset, setPendingPreset] = useState<HvacPreset | null>(null);

  const applyPreset = useCallback((preset: HvacPreset) => {
    setValues((prev) => ({ ...prev, ...hvacPresetValues(preset) }));
    setMagnetic(preset.magnetic);
  }, []);

  const choosePreset = useCallback(
    (id: string) => {
      const preset = HVAC_PRESETS.find((p) => p.id === id);
      if (!preset) return;
      // Values typed by hand are not thrown away without a yes; a preset's own
      // values, or an empty form, are replaced straight away.
      const edited = !currentPreset && allParams.some((p) => !BURIAL_KEYS.includes(p.key) && values[p.key]?.trim());
      if (edited) setPendingPreset(preset);
      else applyPreset(preset);
    },
    [applyPreset, currentPreset, values],
  );

  const hasChanges = useMemo(() => {
    if (fileName !== savedState.name) return true;
    if (fileTag !== savedState.tag) return true;
    if (magnetic !== savedState.magnetic) return true;
    if (!sameUnits(units, savedState.units)) return true;
    return Object.keys(values).some((k) => values[k] !== savedState.values[k]);
  }, [fileName, fileTag, magnetic, values, units, savedState]);

  const handleNameChange = useCallback((next: string) => {
    setFileName(next);
    if (!tagTouched) setFileTag(slugifyTag(next));
  }, [tagTouched]);

  const handleTagChange = useCallback((next: string) => {
    setTagTouched(true);
    setFileTag(next);
  }, []);

  const emptyRequired = useMemo(() => {
    const empty: string[] = [];
    if (!fileName.trim()) empty.push("fileName");
    if (!isValidTag(fileTag)) empty.push("fileTag");
    // Params flagged `optional` in shared-param-defs may stay blank; the burial
    // depth is only required once the cable is marked as buried.
    cableParams.forEach((p) => { if (!p.optional && !values[p.key]?.trim()) empty.push(p.key); });
    if (buried && !values.burial_depth?.trim()) empty.push("burial_depth");
    if (magnetic) {
      magneticParams.forEach((p) => { if (!p.optional && !values[p.key]?.trim()) empty.push(p.key); });
    }
    return new Set(empty);
  }, [fileName, fileTag, values, magnetic, buried]);

  const invalidNumbers = useMemo(() => {
    const invalid: string[] = [];
    coreParams.forEach((p) => {
      if (!isNumericParam(p) || (p.key === "burial_depth" && !buried)) return;
      if (values[p.key] && isNaN(Number(values[p.key]))) invalid.push(p.key);
      /* A choice (the frequency) must be one of its values. */
      if (p.choices && values[p.key] && !p.choices.some((c) => Number(c) === Number(values[p.key]))) invalid.push(p.key);
    });
    if (magnetic) {
      magneticParams.forEach((p) => { if (values[p.key] && isNaN(Number(values[p.key]))) invalid.push(p.key); });
    }
    return new Set(invalid);
  }, [values, magnetic, buried]);

  const canSave = emptyRequired.size === 0 && invalidNumbers.size === 0;

  /* Tell the workspace about unsaved edits so it can guard navigation. */
  useEffect(() => {
    onDirtyChange?.(hasChanges);
  }, [hasChanges, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const handleSave = async () => {
    setTriedSave(true);
    if (!canSave) {
      setSaveError(true);
      setTimeout(() => setSaveError(false), 2000);
      return;
    }
    setIsSaving(true);
    try {
      await onSave?.({ name: fileName, tag: fileTag, magnetic, values, units });
      const snapshot = { name: fileName, tag: fileTag, magnetic, values: { ...values }, units: { ...units } };
      setSavedState(snapshot);
      onSnapshot(snapshot);
      setIsSaving(false);
      setSaveSuccess(true);
      setTriedSave(false);
      setTimeout(() => setSaveSuccess(false), 2000);
    } catch (err) {
      console.error("HVAC save failed:", err);
      setIsSaving(false);
      setSaveError(true);
      setTimeout(() => setSaveError(false), 2000);
    }
  };

  const handleClear = () => {
    const empty: Record<string, string> = {};
    allParams.forEach((p) => { empty[p.key] = ""; });
    setValues(empty);
    setFileName("");
    setFileTag("");
    setTagTouched(false);
    setTriedSave(false);
  };

  const { requestClose, discardDialog } = useDiscardGuard(hasChanges, onClose);

  const flagged = (key: string) => triedSave && (emptyRequired.has(key) || invalidNumbers.has(key));

  return (
    <FormShell
      title={fileName.trim() || (isExisting ? "Untitled HVAC cable" : "New HVAC cable")}
      chip={magnetic ? "HVAC with magnetic armour" : "HVAC"}
      onClose={requestClose}
      closeLabel="Close the HVAC cable model"
      meta={
        <>
          {fileTag && <span className="ui-num shrink-0 text-ink-3" data-tip="This file's tag. Batches and runs refer to the file by it.">@{fileTag}</span>}
          {readOnly && <span className="shrink-0">View only</span>}
          <UnsavedChanges
            dirty={hasChanges && !locked}
            isSaving={isSaving}
            success={saveSuccess}
            error={saveError}
            errorLabel={!canSave ? "Fill in the required fields" : "Save failed"}
          />
        </>
      }
      actions={
        <FormActions
          readOnly={readOnly}
          locked={locked}
          isExisting={isExisting}
          hasChanges={hasChanges}
          isSaving={isSaving}
          onEdit={() => setLocked(false)}
          onLock={() => setLocked(true)}
          onDiscard={onDiscard}
          onSave={handleSave}
          onClear={handleClear}
        />
      }
    >
      {discardDialog}

      <FormSection title="File">
        <NameTagFields
          idPrefix="hvac"
          name={fileName}
          tag={fileTag}
          onNameChange={handleNameChange}
          onTagChange={handleTagChange}
          disabled={locked}
          showErrors={triedSave}
          namePlaceholder="For example, North Sea HVAC"
        />
      </FormSection>

      <ConfirmDialog
        open={pendingPreset !== null}
        mode="standard"
        title="Replace the cable values?"
        message={`The values in this form match none of the starting cables. Starting from “${pendingPreset?.label ?? "this cable"}” replaces every cable and armour value, and sets the magnetic armour switch. The name, tag and installation stay as they are.`}
        confirmLabel="Replace values"
        cancelLabel="Keep my values"
        onClose={() => setPendingPreset(null)}
        onConfirm={() => {
          if (pendingPreset) applyPreset(pendingPreset);
          setPendingPreset(null);
        }}
      />

      <FormSection title="Cable" help="Three-phase helical cable: geometry, sheath and loading.">
        <div className="mb-3 max-w-[24rem]">
          <Select
            id="hvac-start-from"
            label="Start from"
            value={currentPreset?.id ?? CUSTOM}
            onValueChange={choosePreset}
            groups={[{ items: PRESET_ITEMS }]}
            disabled={locked}
            tip={
              locked
                ? "The starting cable these values equal, or Custom. Select Edit to change it."
                : "Fill every cable value and the magnetic armour switch from a published cable. Custom: the values match none of them."
            }
          />
        </div>
        <FieldGrid>
          {cableParams.map((param) => (
            <ParamField
              key={param.key}
              idPrefix="hvac"
              param={param}
              value={values[param.key]}
              onChange={(val) => updateValue(param.key, val)}
              readOnly={locked}
              flagged={flagged(param.key)}
              displayUnit={units[param.key]}
              onUnitChange={(unit) => updateUnit(param.key, unit)}
            />
          ))}
        </FieldGrid>
      </FormSection>

      <FormSection
        title="Magnetic armour"
        help={
          magnetic
            ? "Steel-wire armour around the cable. Its permeability is complex: a real and an imaginary part."
            : "Off: the cable is modelled without magnetic armour, which also covers a cable with non-magnetic armour. Switch on to model a magnetic steel-wire armour layer."
        }
        action={
          <Switch
            label="Magnetic armour"
            checked={magnetic}
            disabled={locked}
            onChange={(next) => setMagnetic(next)}
            tip={
              locked
                ? "Whether the cable has magnetic steel-wire armour. Select Edit to change it."
                : "Model a magnetic steel-wire armour layer, which screens part of the field. Its values appear below when on. Leave it off for a cable with non-magnetic armour: that is the basic case."
            }
          />
        }
      >
        {magnetic ? (
          <FieldGrid>
            {magneticParams.map((param) => (
              <ParamField
                key={param.key}
                idPrefix="hvac"
                param={param}
                value={values[param.key]}
                onChange={(val) => updateValue(param.key, val)}
                readOnly={locked}
                flagged={flagged(param.key)}
                displayUnit={units[param.key]}
                onUnitChange={(unit) => updateUnit(param.key, unit)}
              />
            ))}
          </FieldGrid>
        ) : null}
      </FormSection>

      <FormSection
        title="Installation"
        help={
          buried
            ? "Depth from the seabed down to the cable centre. The seabed is drawn on every cross-section, and the field along it is reported. The water depth is optional."
            : "Off: the cable lies on the seabed. Switch on to bury it and see the field along the seabed. The water depth is optional."
        }
        action={
          <Switch
            label="Buried"
            checked={buried}
            disabled={locked}
            onChange={setBuried}
            tip={
              locked
                ? "Whether the cable lies below the seabed. Select Edit to change it."
                : "Bury the cable below the seabed. The seabed is then drawn on the maps and the field along it reported."
            }
          />
        }
      >
        <FieldGrid>
          {buried ? (
            <ParamField
              idPrefix="hvac"
              param={burialDepthParam}
              value={values.burial_depth}
              onChange={(val) => updateValue("burial_depth", val)}
              readOnly={locked}
              flagged={flagged("burial_depth")}
              displayUnit={units.burial_depth}
              onUnitChange={(unit) => updateUnit("burial_depth", unit)}
            />
          ) : null}
          <ParamField
            idPrefix="hvac"
            param={waterDepthParam}
            value={values.water_depth}
            onChange={(val) => updateValue("water_depth", val)}
            readOnly={locked}
            flagged={flagged("water_depth")}
            displayUnit={units.water_depth}
            onUnitChange={(unit) => updateUnit("water_depth", unit)}
          />
        </FieldGrid>
      </FormSection>

      <FormSection title="Cross-section" help="The cable drawn to scale from the values above. It redraws as they change.">
        <CableDiagramView kind="hvac" values={values} magnetic={magnetic} />
      </FormSection>
    </FormShell>
  );
}

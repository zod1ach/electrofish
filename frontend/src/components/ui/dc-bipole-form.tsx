import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { Globe2 } from "lucide-react";
import { UnsavedChanges } from "@/components/ui/unsaved-changes";
import {
  FieldGrid,
  FormActions,
  FormField,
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
import { WMMMap, type LinePoint, type WMMMapHandle } from "@/components/ui/wmm-map";
import { CaptureButton } from "@/components/ui/capture-button";
import { MapFigureButton } from "@/components/ui/map-figure-dialog";
import { FieldCompass } from "@/components/ui/field-compass";
import { CableDiagramView } from "@/components/ui/cable-diagram";
import { api } from "@/lib/api";
import { fieldGeometry } from "@/lib/field-geometry";
import { dcNewFileValues, EARTH_FIELD_KEY, includesEarthField, isEarthOnlyKey } from "@/lib/earth-field";
import { useProjectMode } from "@/lib/project-mode";

/* ── Parameter definitions (from shared source) ── */
import {
  BURIAL_KEYS,
  DC_CABLE_PARAMS,
  DC_CONFIG_ONLY,
  DC_EARTH_PARAMS,
  isNumericParam,
  type ParamDef,
} from "@/lib/shared-param-defs";
import { sameUnits, withUnit } from "@/lib/input-units";

type Param = ParamDef & { default: number | string };
const cableParams = DC_CABLE_PARAMS as unknown as Param[];
const earthParams = DC_EARTH_PARAMS as unknown as Param[];
const allDcParams = [...cableParams, ...earthParams];
const configParam = cableParams.find((p) => p.key === "cable_config")!;
const burialDepthParam = cableParams.find((p) => p.key === "burial_depth")!;
const waterDepthParam = cableParams.find((p) => p.key === "water_depth")!;
/** The cable grid: everything but the configuration choice, the burial keys and the field switch. */
const gridParams = cableParams.filter(
  (p) => p.key !== "cable_config" && p.key !== EARTH_FIELD_KEY && !BURIAL_KEYS.includes(p.key),
);

/** What the background field switch does, for its section and its tip. */
const EARTH_SWITCH_TIP =
  "On: the cable's field is added to the Earth's field at a location, giving the perturbation, compass deviation and anomaly outputs. Off: only the cable's own field is computed.";

type DcConfig = "bipole" | "monopole" | "monopole_return";

const CONFIG_CHIP: Record<DcConfig, string> = {
  bipole: "DC bipole",
  monopole: "DC monopole",
  monopole_return: "DC monopole with return",
};

const CONFIG_HELP: Record<DcConfig, string> = {
  bipole: "Two cables carrying the current out and back. Leave the pole spacing blank (or 0) for touching cables.",
  monopole: "One cable. The current returns through the sea or an electrode.",
  monopole_return:
    "The main cable and a separate, smaller return cable carrying the current back. Blank values: a return cable half the main radius, touching the main cable.",
};

/** Does this parameter apply to the given configuration? */
function applies(key: string, config: DcConfig): boolean {
  const only = DC_CONFIG_ONLY[key];
  return !only || only.includes(config);
}

interface DcFileSnapshot {
  name: string;
  tag: string;
  values: Record<string, string>;
  location?: { lat: number; lng: number };
  /** The unit each value is shown in, by key, when not the stored unit. */
  units?: Record<string, string>;
}

/* ── Main form ── */
interface DCBipoleFormProps {
  onClose?: () => void;
  /** Reports unsaved-edit state so the workspace can guard navigation. */
  onDirtyChange?: (dirty: boolean) => void;
  onSave?: (data: {
    name: string;
    tag: string;
    values: Record<string, string>;
    location?: { lat: number; lng: number };
    units: Record<string, string>;
  }) => Promise<void> | void;
  existingFile?: DcFileSnapshot;
  readOnly?: boolean;
}

/**
 * DC bipole cable model form. Discard remounts the body from the last saved
 * snapshot (see `useFormSeed`), which also restores the map pin.
 */
export function DCBipoleForm(props: DCBipoleFormProps) {
  const { seed, setSeed, generation, discard } = useFormSeed(props.existingFile);
  return (
    <DCBipoleFormBody
      key={generation}
      {...props}
      seed={seed}
      isExisting={!!props.existingFile}
      onSnapshot={setSeed}
      onDiscard={discard}
    />
  );
}

interface DCBipoleFormBodyProps extends DCBipoleFormProps {
  seed?: DcFileSnapshot;
  isExisting: boolean;
  onSnapshot: (saved: DcFileSnapshot) => void;
  onDiscard: () => void;
}

function DCBipoleFormBody({
  onClose,
  onDirtyChange,
  onSave,
  seed,
  isExisting,
  onSnapshot,
  onDiscard,
  readOnly = false,
}: DCBipoleFormBodyProps) {
  const mapHandleRef = useRef<WMMMapHandle>(null);

  const [locked, setLocked] = useState(isExisting || readOnly);
  const [fileName, setFileName] = useState(seed?.name ?? "");
  const [fileTag, setFileTag] = useState(seed?.tag ?? "");
  /* The tag follows the name until the user edits it by hand. */
  const [tagTouched, setTagTouched] = useState(!!seed?.tag);
  const [pinLocation, setPinLocation] = useState<LinePoint | null>(seed?.location ?? null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [triedSave, setTriedSave] = useState(false);

  const { mode } = useProjectMode();
  const defaultValues = useMemo(() => {
    if (seed?.values && Object.keys(seed.values).length > 0) return { ...seed.values };
    // A new file: the background field is off in a Basic project, on in Advanced.
    return dcNewFileValues(mode);
    // Mount-once seed for the uncontrolled form state below. Re-running it
    // when `seed` changes would throw away whatever the user has typed since,
    // so the empty deps array is the point (Discard remounts instead).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [values, setValues] = useState<Record<string, string>>(() => ({ ...defaultValues }));
  /* Display units only: `values` always hold the stored unit. */
  const [units, setUnits] = useState<Record<string, string>>(() => ({ ...seed?.units }));
  const [savedState, setSavedState] = useState(() => ({
    name: seed?.name ?? "",
    tag: seed?.tag ?? "",
    values: { ...defaultValues },
    location: seed?.location ?? null,
    units: { ...seed?.units },
  }));

  const updateValue = useCallback((key: string, val: string) => {
    setValues((prev) => ({ ...prev, [key]: val }));
  }, []);

  const updateUnit = useCallback((key: string, unit: string) => {
    setUnits((prev) => withUnit(prev, key, unit));
  }, []);

  /* Files saved without a configuration are bipoles. */
  const config: DcConfig = (["bipole", "monopole", "monopole_return"] as const).includes(
    values.cable_config as DcConfig,
  )
    ? (values.cable_config as DcConfig)
    : "bipole";
  const buried = values.buried === "true";
  const setBuried = useCallback((next: boolean) => {
    setValues((prev) => ({
      ...prev,
      buried: next ? "true" : "false",
      burial_depth: next && !prev.burial_depth?.trim() ? String(burialDepthParam.default) : prev.burial_depth ?? "",
    }));
  }, []);

  /* Without the background field the location, the Earth field and the cable
   * direction are hidden. Their values are kept, and never block saving. */
  const earthOn = includesEarthField(values);
  const setEarthOn = useCallback((next: boolean) => {
    setValues((prev) => ({ ...prev, [EARTH_FIELD_KEY]: next ? "true" : "false" }));
  }, []);
  const shown = useCallback((key: string) => earthOn || !isEarthOnlyKey(key), [earthOn]);

  const geometry = useMemo(
    () =>
      fieldGeometry(
        Number(values.B_earth_X),
        Number(values.B_earth_Y),
        Number(values.B_earth_Z),
        Number(values.cable_angle),
        values.cable_slope?.trim() ? Number(values.cable_slope) : 0,
      ),
    [values.B_earth_X, values.B_earth_Y, values.B_earth_Z, values.cable_angle, values.cable_slope],
  );

  const hasChanges = useMemo(() => {
    if (fileName !== savedState.name) return true;
    if (fileTag !== savedState.tag) return true;
    if ((pinLocation?.lat ?? null) !== (savedState.location?.lat ?? null)) return true;
    if ((pinLocation?.lng ?? null) !== (savedState.location?.lng ?? null)) return true;
    if (!sameUnits(units, savedState.units)) return true;
    return Object.keys(values).some((k) => values[k] !== savedState.values[k]);
  }, [fileName, fileTag, pinLocation, values, units, savedState]);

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
    // Params flagged `optional` in shared-param-defs (e.g. wmm_date) may stay
    // blank; configuration-specific params only count for their configuration,
    // and the burial depth only once the cable is buried.
    allDcParams.forEach((p) => {
      if (p.optional || p.kind === "toggle" || p.key === "cable_config" || !applies(p.key, config)) return;
      if (p.key === "burial_depth" && !buried) return;
      if (!shown(p.key)) return;
      if (!values[p.key]?.trim()) empty.push(p.key);
    });
    return new Set(empty);
  }, [fileName, fileTag, values, config, buried, shown]);

  const invalidNumbers = useMemo(() => {
    const invalid: string[] = [];
    allDcParams.forEach((p) => {
      if (!isNumericParam(p) || !applies(p.key, config)) return; // dates, choices, toggles
      if (p.key === "burial_depth" && !buried) return;
      if (!shown(p.key)) return;
      if (values[p.key] && isNaN(Number(values[p.key]))) invalid.push(p.key);
    });
    return new Set(invalid);
  }, [values, config, buried, shown]);

  const hasLocation = !!pinLocation;
  /* The location is only needed to place the Earth's field. */
  const locationOk = hasLocation || !earthOn;
  const canSave = emptyRequired.size === 0 && invalidNumbers.size === 0 && locationOk;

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
      await onSave?.({ name: fileName, tag: fileTag, values, location: pinLocation ?? undefined, units });
      setSavedState({ name: fileName, tag: fileTag, values: { ...values }, location: pinLocation, units: { ...units } });
      onSnapshot({ name: fileName, tag: fileTag, values: { ...values }, location: pinLocation ?? undefined, units: { ...units } });
      setIsSaving(false);
      setSaveSuccess(true);
      setTriedSave(false);
      setTimeout(() => setSaveSuccess(false), 2000);
    } catch (err) {
      console.error("DC Bipole save failed:", err);
      setIsSaving(false);
      setSaveError(true);
      setTimeout(() => setSaveError(false), 2000);
    }
  };

  const handleClear = () => {
    const empty: Record<string, string> = {};
    allDcParams.forEach((p) => { empty[p.key] = ""; });
    // A switch, not a field: clearing keeps it where it was.
    empty[EARTH_FIELD_KEY] = earthOn ? "true" : "false";
    setValues(empty);
    setFileName("");
    setFileTag("");
    setTagTouched(false);
    setPinLocation(null);
    setTriedSave(false);
  };

  const { requestClose, discardDialog } = useDiscardGuard(hasChanges, onClose);

  const flagged = (key: string) => triedSave && (emptyRequired.has(key) || invalidNumbers.has(key));
  const locationMissing = triedSave && !locationOk;

  /* Typing a coordinate moves the pin; the other coordinate defaults to 0. */
  const setLat = (lat: number) => {
    const pt = { lat, lng: pinLocation?.lng ?? 0 };
    setPinLocation(pt);
    mapHandleRef.current?.placePin(pt);
  };
  const setLng = (lng: number) => {
    const pt = { lat: pinLocation?.lat ?? 0, lng };
    setPinLocation(pt);
    mapHandleRef.current?.placePin(pt);
  };

  return (
    <FormShell
      title={fileName.trim() || (isExisting ? "Untitled DC cable" : "New DC cable")}
      chip={CONFIG_CHIP[config]}
      onClose={requestClose}
      closeLabel="Close the DC cable model"
      meta={
        <>
          {fileTag && <span className="ui-num shrink-0 text-ink-3" data-tip="This file's tag. Batches and runs refer to the file by it.">@{fileTag}</span>}
          {readOnly && <span className="shrink-0">View only</span>}
          <UnsavedChanges
            dirty={hasChanges && !locked}
            isSaving={isSaving}
            success={saveSuccess}
            error={saveError}
            errorLabel={!locationOk ? "Place the cable on the map first" : !canSave ? "Fill in the required fields" : "Save failed"}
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
          idPrefix="dc"
          name={fileName}
          tag={fileTag}
          onNameChange={handleNameChange}
          onTagChange={handleTagChange}
          disabled={locked}
          showErrors={triedSave}
          namePlaceholder="For example, North Sea DC Link"
        />
      </FormSection>

      <FormSection title="Cable" help={CONFIG_HELP[config]}>
        <div className="mb-4">
          <ParamField
            idPrefix="dc"
            param={configParam}
            value={values.cable_config || "bipole"}
            onChange={(val) => updateValue("cable_config", val)}
            readOnly={locked}
          />
        </div>
        <FieldGrid>
          {gridParams
            .filter((param) => applies(param.key, config) && shown(param.key))
            .map((param) => (
              <ParamField
                key={param.key}
                idPrefix="dc"
                param={
                  param.key === "r_DC" && config === "monopole_return"
                    ? { ...param, label: "Main Cable Radius" }
                    : param
                }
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
              idPrefix="dc"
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
            idPrefix="dc"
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

      <FormSection title="Cross-section" help="The cables drawn to scale from the values above, with the sign of each one's current. It redraws as they change.">
        <CableDiagramView kind="dc" values={values} />
      </FormSection>

      <FormSection
        title="Background geomagnetic field"
        help={
          earthOn
            ? "Included: the cable's field is added to the Earth's field at the location below, giving the perturbation, compass deviation and anomaly outputs."
            : "Not included: only the cable's own field is computed. Switch on to place the cable at a location and see how it disturbs the Earth's field."
        }
        action={
          <Switch
            label="Include"
            checked={earthOn}
            disabled={locked}
            onChange={setEarthOn}
            tip={locked ? `${EARTH_SWITCH_TIP} Select Edit to change it.` : EARTH_SWITCH_TIP}
          />
        }
      />

      {earthOn && (
      <FormSection
        title="Location"
        help={locked ? "Where the cable lies." : "Click the map to place the cable, or type its coordinates."}
        action={
          <MapFigureButton
            subject={
              pinLocation
                ? {
                    kind: "location",
                    lon: pinLocation.lng,
                    lat: pinLocation.lat,
                    heading: (values.cable_angle ?? "").trim() === "" ? null : Number(values.cable_angle),
                  }
                : null
            }
            name={fileName.trim() || "DC cable"}
            disabledTip="Place the cable on the map first, then make a map of its location"
          />
        }
      >
        <FieldGrid className="mb-3">
          <CoordField
            id="dc-lat"
            label="Latitude"
            value={pinLocation?.lat ?? null}
            onCommit={setLat}
            readOnly={locked}
            error={locationMissing ? "Required" : null}
          />
          <CoordField
            id="dc-lng"
            label="Longitude"
            value={pinLocation?.lng ?? null}
            onCommit={setLng}
            readOnly={locked}
            error={locationMissing ? "Required" : null}
          />
        </FieldGrid>

        {/* Map — click to set the pin used for the WMM lookup */}
        <WMMMap
          ref={mapHandleRef}
          mode="pin"
          disabled={locked}
          initialPin={pinLocation ?? undefined}
          onPinChange={(pt) => setPinLocation(pt)}
          onClear={() => {
            setPinLocation(null);
            updateValue("B_earth_X", "");
            updateValue("B_earth_Y", "");
            updateValue("B_earth_Z", "");
          }}
          className="h-[300px] w-full"
        />
      </FormSection>
      )}

      {earthOn && (
      <FormSection
        title="Earth field"
        help={
          locked
            ? "The background geomagnetic field the cable's own field adds to."
            : "Look the field up from the World Magnetic Model at the pinned location, or type the components."
        }
        action={
          !locked && (
            <CaptureButton
              disabled={!pinLocation}
              tip={
                pinLocation
                  ? "Fill Bx, By and Bz from the World Magnetic Model at the pin, for the WMM date or today"
                  : "Place a pin on the map first, then look up the Earth's field there"
              }
              icon={Globe2}
              onCapture={async () => {
                if (!pinLocation) return;
                const res = await api.dcBipoleWmm(pinLocation.lat, pinLocation.lng, values["wmm_date"] || undefined);
                if (res.status === "success") {
                  updateValue("B_earth_X", String(res.Bx));
                  updateValue("B_earth_Y", String(res.By));
                  updateValue("B_earth_Z", String(res.Bz));
                }
              }}
              text="Look up"
              workingText="Looking up…"
              successText="Updated"
              minDuration={600}
            />
          )
        }
      >
        <FieldGrid>
          {earthParams.map((param) => (
            <ParamField
              key={param.key}
              idPrefix="dc"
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
      )}

      {earthOn && (
        <FormSection
          title="Field and cable directions"
          help="How the Earth's field lines up with the cable. Parallel and perpendicular cables perturb the field very differently."
        >
          <FieldCompass geometry={geometry} compact />
        </FormSection>
      )}
    </FormShell>
  );
}

/**
 * A coordinate box that keeps the user's own text while they type ("-", "5.")
 * and moves the pin whenever the text parses. A pin placed on the map
 * replaces the text with the pin's value.
 */
function CoordField({
  id,
  label,
  value,
  onCommit,
  readOnly,
  error,
}: {
  id: string;
  label: string;
  value: number | null;
  onCommit: (v: number) => void;
  readOnly?: boolean;
  error?: string | null;
}) {
  const [text, setText] = useState(value == null ? "" : value.toFixed(4));

  useEffect(() => {
    setText((prev) => {
      const parsed = parseFloat(prev);
      if (value == null) return isNaN(parsed) ? prev : "";
      return !isNaN(parsed) && Math.abs(parsed - value) < 1e-9 ? prev : value.toFixed(4);
    });
  }, [value]);

  return (
    <FormField
      id={id}
      label={label}
      unit="°"
      value={readOnly ? (value == null ? "" : value.toFixed(4)) : text}
      onChange={(raw) => {
        setText(raw);
        const n = parseFloat(raw);
        if (!isNaN(n)) onCommit(n);
      }}
      readOnly={readOnly}
      placeholder={label === "Latitude" ? "50.9" : "-1.4"}
      tip={
        label === "Latitude"
          ? "Latitude of the cable in decimal degrees, negative south of the equator. Typing it moves the pin."
          : "Longitude of the cable in decimal degrees, negative west of Greenwich. Typing it moves the pin."
      }
      error={error}
    />
  );
}

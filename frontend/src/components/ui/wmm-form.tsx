import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { Crosshair, Save } from "lucide-react";
import { UnsavedChanges } from "@/components/ui/unsaved-changes";
import {
  FieldGrid,
  FormActions,
  FormField,
  FormSection,
  FormShell,
  NameTagFields,
  ParamField,
  isValidTag,
  slugifyTag,
  useDiscardGuard,
  useFormSeed,
} from "@/components/ui/form-shell";
import { WMMMap, type BBox, type LinePoint, type WMMMapHandle } from "@/components/ui/wmm-map";
import { CaptureButton } from "@/components/ui/capture-button";
import { RouteFileActions, RoutePointsTable } from "@/components/ui/route-import";
import { MapFigureButton } from "@/components/ui/map-figure-dialog";
import type { MapSubject } from "@/lib/map-figure";
import { interpolateLinePoints, totalLineKm } from "@/lib/geo-utils";
import { hasMaptilerKey } from "@/lib/maptiler-key";

/* ── Parameter definitions ── */
interface Param {
  key: string;
  label: string;
  unit: string;
  default: number | string;
  type?: "number" | "text";
  /** `true` when the form may be saved with this field left blank. */
  optional?: boolean;
  /** What it is, for the field's info button. */
  help?: string;
}

const DATE_HELP =
  "Date the World Magnetic Model is evaluated for, as DD/MM/YYYY, within 01/01/2025 to 31/12/2029. A run can set its own date. Blank: today's date.";

// The dates are optional for the same reason as DC's wmm_date: a blank date
// means "let the backend resolve it", so it must not block saving a new file.
const gridParams: Param[] = [
  {
    key: "dpi",
    label: "DPI",
    unit: "px",
    default: 150,
    help: "Image resolution kept with older files, in dots per inch (72 to 600). Plots are drawn in the app, so it does not change what you see.",
  },
  { key: "date", label: "Date", unit: "DD/MM/YYYY", default: "", type: "text", optional: true, help: DATE_HELP },
];

const lineParams: Param[] = [
  {
    key: "n_points",
    label: "Interpolation Points",
    unit: "",
    default: 200,
    help: "Number of sample points spaced evenly along the route between its waypoints: the points Capture places, and the points a line profile run evaluates the WMM at unless the run sets its own number. From 2 to 10 000 (200 by default).",
  },
  { key: "date_line", label: "Date", unit: "DD/MM/YYYY", default: "", type: "text", optional: true, help: DATE_HELP },
];

const allParams = [...gridParams, ...lineParams];

const BOUND_FIELDS = [
  { key: "lon0", label: "Min longitude", help: "Western edge of the area, in degrees of longitude from −180 to 180 (east positive)." },
  { key: "lon1", label: "Max longitude", help: "Eastern edge of the area, in degrees of longitude from −180 to 180 (east positive)." },
  { key: "lat0", label: "Min latitude", help: "Southern edge of the area, in degrees of latitude from −90 to 90 (north positive)." },
  { key: "lat1", label: "Max latitude", help: "Northern edge of the area, in degrees of latitude from −90 to 90 (north positive)." },
] as const;

/** Waypoints as the file stores them: one "lng,lat" line each, 4 decimals. */
function waypointText(points: LinePoint[]): string {
  return points.map((p) => `${p.lng.toFixed(4)},${p.lat.toFixed(4)}`).join("\n");
}

interface WmmFileSnapshot {
  name: string;
  tag: string;
  mode: "grid" | "line";
  values: Record<string, string>;
  coordinates?: string;
  waypoints?: string;
}

/* ── Main form ── */
interface WMMFormProps {
  onClose?: () => void;
  /** Reports unsaved-edit state so the workspace can guard navigation. */
  onDirtyChange?: (dirty: boolean) => void;
  onSave?: (data: { name: string; tag: string; mode: "grid" | "line"; values: Record<string, string>; coordinates?: string; waypoints?: string }) => Promise<void> | void;
  existingFile?: WmmFileSnapshot;
  initialMode?: "grid" | "line";
  readOnly?: boolean;
}

/**
 * WMM grid / line form. Discard remounts the body from the last saved
 * snapshot (see `useFormSeed`), which also redraws the map.
 */
export function WMMForm(props: WMMFormProps) {
  const { seed, setSeed, generation, discard } = useFormSeed(props.existingFile);
  return (
    <WMMFormBody
      key={generation}
      {...props}
      seed={seed}
      isExisting={!!props.existingFile}
      onSnapshot={setSeed}
      onDiscard={discard}
    />
  );
}

interface WMMFormBodyProps extends WMMFormProps {
  seed?: WmmFileSnapshot;
  isExisting: boolean;
  onSnapshot: (saved: WmmFileSnapshot) => void;
  onDiscard: () => void;
}

function WMMFormBody({
  onClose,
  onDirtyChange,
  onSave,
  seed,
  isExisting,
  onSnapshot,
  onDiscard,
  initialMode,
  readOnly = false,
}: WMMFormBodyProps) {
  const mapHandleRef = useRef<WMMMapHandle>(null);

  const [locked, setLocked] = useState(isExisting || readOnly);

  // Waypoints are draggable only while the form is unlocked.
  const setLockedState = useCallback((nextLocked: boolean) => {
    setLocked(nextLocked);
    mapHandleRef.current?.setMarkersEnabled(!nextLocked);
  }, []);

  const mode = seed?.mode ?? initialMode ?? "grid";
  const [fileName, setFileName] = useState(seed?.name ?? "");
  const [fileTag, setFileTag] = useState(seed?.tag ?? "");
  /* The tag follows the name until the user edits it by hand. */
  const [tagTouched, setTagTouched] = useState(!!seed?.tag);
  const [coordinates, setCoordinates] = useState(seed?.coordinates ?? "");
  // Reconstruct bbox/line from saved values
  const savedBBox = useMemo<BBox | null>(() => {
    const v = seed?.values;
    if (!v?.lon0 || !v?.lon1 || !v?.lat0 || !v?.lat1) return null;
    return { lonMin: +v.lon0, lonMax: +v.lon1, latMin: +v.lat0, latMax: +v.lat1 };
  }, [seed]);

  const savedLine = useMemo<LinePoint[]>(() => {
    // Use waypoints (original clicks) for rendering, not all coordinates
    const wpStr = seed?.waypoints;
    if (wpStr) {
      return wpStr.split("\n").filter(Boolean).map((l) => {
        const [lng, lat] = l.split(",").map(Number);
        return { lng, lat };
      });
    }
    // Fallback to coordinates if no waypoints saved (legacy data)
    const coordStr = seed?.coordinates;
    if (!coordStr) return [];
    return coordStr.split("\n").filter(Boolean).map((l) => {
      const [lng, lat] = l.split(",").map(Number);
      return { lng, lat };
    });
  }, [seed]);

  const [bbox, setBBox] = useState<BBox | null>(savedBBox);
  const [linePoints, setLinePoints] = useState<LinePoint[]>(savedLine);
  const [capturedCoords, setCapturedCoords] = useState<{ lon: number; lat: number }[] | null>(() => {
    if (savedBBox) {
      return [
        { lon: savedBBox.lonMin, lat: savedBBox.latMin },
        { lon: savedBBox.lonMax, lat: savedBBox.latMin },
        { lon: savedBBox.lonMax, lat: savedBBox.latMax },
        { lon: savedBBox.lonMin, lat: savedBBox.latMax },
      ];
    }
    return null;
  });
  const [captured, setCaptured] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [triedSave, setTriedSave] = useState(false);
  /* Without a basemap (no map key, or offline) the route is listed instead. */
  const [mapAvailable, setMapAvailable] = useState(() => hasMaptilerKey());

  const defaultValues = useMemo(() => {
    if (seed?.values && Object.keys(seed.values).length > 0) return { ...seed.values };
    const init: Record<string, string> = {};
    allParams.forEach((p) => { init[p.key] = String(p.default); });
    return init;
    // Mount-once seed for the uncontrolled form state below. Re-running it
    // when `seed` changes would throw away whatever the user has typed since,
    // so the empty deps array is the point (Discard remounts instead).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [values, setValues] = useState<Record<string, string>>(() => ({ ...defaultValues }));
  const [savedState, setSavedState] = useState(() => ({
    name: seed?.name ?? "",
    tag: seed?.tag ?? "",
    mode: seed?.mode ?? "grid" as "grid" | "line",
    values: { ...defaultValues },
    // Matches the initial `coordinates` state, so a fresh form opens clean.
    coordinates: seed?.coordinates ?? "",
    // Written from the points drawn, so a legacy file without waypoints opens clean too.
    waypoints: waypointText(savedLine),
  }));

  const updateValue = useCallback((key: string, val: string) => {
    setValues((prev) => ({ ...prev, [key]: val }));
  }, []);

  const hasChanges = useMemo(() => {
    if (fileName !== savedState.name) return true;
    if (fileTag !== savedState.tag) return true;
    if (mode !== savedState.mode) return true;
    if (coordinates !== savedState.coordinates) return true;
    if (mode === "line" && waypointText(linePoints) !== savedState.waypoints) return true;
    return Object.keys(values).some((k) => values[k] !== savedState.values[k]);
  }, [fileName, fileTag, mode, coordinates, linePoints, values, savedState]);

  const activeParams = mode === "grid" ? gridParams : lineParams;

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
    activeParams.forEach((p) => { if (!p.optional && !values[p.key]?.trim()) empty.push(p.key); });
    return new Set(empty);
  }, [fileName, fileTag, values, activeParams]);

  const invalidNumbers = useMemo(() => {
    const invalid: string[] = [];
    activeParams.forEach((p) => {
      if (p.type === "text") return;
      if (values[p.key] && isNaN(Number(values[p.key]))) invalid.push(p.key);
    });
    return new Set(invalid);
  }, [values, activeParams]);

  /* A max bound must be above its min, or the grid has no points. */
  const boundOrder = useMemo(() => {
    const wrong = new Set<string>();
    if (mode !== "grid") return wrong;
    const num = (key: string) => {
      const s = (values[key] ?? "").trim();
      return s === "" ? NaN : Number(s);
    };
    if (num("lon1") <= num("lon0")) wrong.add("lon1");
    if (num("lat1") <= num("lat0")) wrong.add("lat1");
    return wrong;
  }, [mode, values]);

  const hasCoords = mode === "grid" ? !!bbox : linePoints.length >= 2;
  const canSave = emptyRequired.size === 0 && invalidNumbers.size === 0 && boundOrder.size === 0 && hasCoords;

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
      // Save waypoints separately from interpolated coordinates
      const waypointStr = waypointText(linePoints);
      await onSave?.({ name: fileName, tag: fileTag, mode, values, coordinates, waypoints: waypointStr });
      setSavedState({ name: fileName, tag: fileTag, mode, values: { ...values }, coordinates, waypoints: waypointStr });
      onSnapshot({ name: fileName, tag: fileTag, mode, values: { ...values }, coordinates, waypoints: waypointStr });
      setIsSaving(false);
      setSaveSuccess(true);
      setTriedSave(false);
      setTimeout(() => setSaveSuccess(false), 2000);
    } catch (err) {
      console.error("WMM save failed:", err);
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
    setCoordinates("");
    setTriedSave(false);
  };

  const { requestClose, discardDialog } = useDiscardGuard(hasChanges, onClose);

  /* A bound typed into its box. The text is stored exactly as typed (so it
   * can be cleared, or start with a minus sign); the drawn area follows once
   * all four bounds are numbers in the right order. */
  const handleBoundChange = (key: (typeof BOUND_FIELDS)[number]["key"], val: string) => {
    updateValue(key, val);
    const v = { ...values, [key]: val };
    const [lonMin, lonMax, latMin, latMax] = (["lon0", "lon1", "lat0", "lat1"] as const).map((k) => {
      const s = (v[k] ?? "").trim();
      return s === "" ? NaN : Number(s);
    });
    if ([lonMin, lonMax, latMin, latMax].every(Number.isFinite) && lonMax > lonMin && latMax > latMin) {
      const next = { lonMin, lonMax, latMin, latMax };
      setBBox(next);
      setCaptured(false);
      mapHandleRef.current?.drawBBox(next);
    }
  };

  /* An area drawn on the map fills in the four bounds. */
  const handleBBoxDrawn = (b: BBox) => {
    setBBox(b);
    setCaptured(false);
    updateValue("lon0", b.lonMin.toFixed(4));
    updateValue("lon1", b.lonMax.toFixed(4));
    updateValue("lat0", b.latMin.toFixed(4));
    updateValue("lat1", b.latMax.toFixed(4));
  };

  const boundValue = (key: (typeof BOUND_FIELDS)[number]["key"]) => values[key] ?? "";

  const handleCapture = async () => {
    if (captured) {
      // "Save coordinates" — collect every captured point and store it
      const allCoords: { lon: number; lat: number }[] = [];
      if (capturedCoords) allCoords.push(...capturedCoords);
      setCoordinates(allCoords.map((c) => `${c.lon},${c.lat}`).join("\n"));
      setCaptured(false);
      return;
    }

    // "Capture"
    if (mode === "grid" && bbox) {
      setCapturedCoords([
        { lon: +bbox.lonMin.toFixed(4), lat: +bbox.latMin.toFixed(4) },
        { lon: +bbox.lonMax.toFixed(4), lat: +bbox.latMin.toFixed(4) },
        { lon: +bbox.lonMax.toFixed(4), lat: +bbox.latMax.toFixed(4) },
        { lon: +bbox.lonMin.toFixed(4), lat: +bbox.latMax.toFixed(4) },
      ]);
      updateValue("lon0", bbox.lonMin.toFixed(4));
      updateValue("lon1", bbox.lonMax.toFixed(4));
      updateValue("lat0", bbox.latMin.toFixed(4));
      updateValue("lat1", bbox.latMax.toFixed(4));
      setCaptured(true);
    } else if (mode === "line") {
      // Calculate interpolation points
      const nPts = parseInt(values["n_points"] || "200", 10);


      const interpPts = interpolateLinePoints(linePoints, nPts);

      // Show the sample points on the map
      mapHandleRef.current?.showInterpolatedPoints(interpPts);

      // Full coordinate list: waypoints first, then the interpolated samples
      const waypointCoords = linePoints.map((p) => ({ lon: +p.lng.toFixed(4), lat: +p.lat.toFixed(4) }));
      const interpCoords = interpPts.map((p) => ({ lon: +p.lng.toFixed(4), lat: +p.lat.toFixed(4) }));
      setCapturedCoords([...waypointCoords, ...interpCoords]);
      setCoordinates([...waypointCoords, ...interpCoords].map((c) => `${c.lon},${c.lat}`).join("\n"));
      setCaptured(true);
    }
  };

  /* An imported route replaces the waypoints exactly as clicks on the map
   * would; the old sample points belonged to the old route. */
  const applyRoute = (pts: LinePoint[]) => {
    setLinePoints(pts);
    setCaptured(false);
    setCapturedCoords(null);
    setCoordinates("");
    mapHandleRef.current?.setLine(pts);
  };

  /* The area or route as it stands, for a map figure. */
  const mapSubject = useMemo<MapSubject | null>(() => {
    if (mode === "grid") {
      return bbox ? { kind: "area", lon0: bbox.lonMin, lon1: bbox.lonMax, lat0: bbox.latMin, lat1: bbox.latMax } : null;
    }
    if (linePoints.length < 2) return null;
    const pts = linePoints.map((p): [number, number] => [p.lng, p.lat]);
    return { kind: "route", points: pts, waypoints: pts };
  }, [mode, bbox, linePoints]);
  const mapFigure = (
    <MapFigureButton
      subject={mapSubject}
      name={fileName.trim() || (mode === "grid" ? "WMM grid" : "WMM line")}
      disabledTip={mode === "grid" ? "Draw or type the area first, then make a map of it" : "Add at least two points to the route first, then make a map of it"}
    />
  );

  const captureDisabled = locked || (mode === "grid" ? !bbox : linePoints.length < 2);
  const lineKm = linePoints.length >= 2 ? totalLineKm(linePoints) : 0;

  const captureRow = !locked && (
    <div className="mt-3 flex min-w-0 items-center justify-between gap-3">
      <CaptureButton
        disabled={captureDisabled}
        icon={captured ? Save : Crosshair}
        tip={
          captureDisabled
            ? mode === "grid" ? "Draw an area on the map first, then capture it" : "Add at least two points first, then capture the route"
            : captured
              ? "Store the captured coordinates with the file"
              : mode === "grid"
                ? "Fix the drawn area's corners as the bounds the calculation uses"
                : "Place the sample points evenly along the route between its waypoints"
        }
        onCapture={handleCapture}
        text={captured ? "Save coordinates" : mode === "grid" ? "Capture area" : "Capture route"}
        /* `captured` flips while the action runs, so the working and done
         * labels read it the other way round from the idle label. */
        workingText={captured ? "Capturing…" : "Saving…"}
        successText={captured ? "Captured" : "Saved"}
        minDuration={captured ? 300 : 600}
      />
      <span className="ui-help min-w-0 truncate text-right" title={captured ? "Captured — save the coordinates to keep them" : undefined}>
        {captured ? "Captured — save the coordinates to keep them" : null}
      </span>
    </div>
  );

  return (
    <FormShell
      title={fileName.trim() || (isExisting ? "Untitled WMM model" : `New WMM ${mode}`)}
      chip={mode === "grid" ? "WMM grid" : "WMM line"}
      onClose={requestClose}
      closeLabel="Close the WMM geomagnetic model"
      meta={
        <>
          {fileTag && <span className="ui-num shrink-0 text-ink-3" data-tip="This file's tag. Batches and runs refer to the file by it.">@{fileTag}</span>}
          {readOnly && <span className="shrink-0">View only</span>}
          <UnsavedChanges
            dirty={hasChanges && !locked}
            isSaving={isSaving}
            success={saveSuccess}
            error={saveError}
            errorLabel={
              !hasCoords
                ? mode === "grid" ? "Draw the area on the map first" : "Add at least two points to the route"
                : boundOrder.size > 0
                  ? "Each max bound must be greater than its min"
                  : !canSave ? "Fill in the required fields" : "Save failed"
            }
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
          onEdit={() => setLockedState(false)}
          onLock={() => setLockedState(true)}
          onDiscard={onDiscard}
          onSave={handleSave}
          onClear={handleClear}
        />
      }
    >
      {discardDialog}

      <FormSection title="File">
        <NameTagFields
          idPrefix="wmm"
          name={fileName}
          tag={fileTag}
          onNameChange={handleNameChange}
          onTagChange={handleTagChange}
          disabled={locked}
          showErrors={triedSave}
          namePlaceholder="For example, North Sea WMM"
        />
      </FormSection>

      <FormSection
        title={mode === "grid" ? "Area" : "Route"}
        help={
          locked
            ? mode === "grid" ? "The area the field is evaluated over." : "The transect the field is evaluated along."
            : mode === "grid"
              ? "Drag on the map to draw the area, or type its bounds. Capture fixes the corners for the calculation."
              : "Click the map to add points along the route, or import a CSV of latitudes and longitudes. Then capture it to place the sample points."
        }
        action={
          mode === "line" ? (
            <div className="flex shrink-0 items-center gap-2">
              <RouteFileActions
                points={linePoints}
                onImport={applyRoute}
                importDisabled={locked}
                fileStem={fileTag || fileName || "route"}
              />
              {mapFigure}
            </div>
          ) : (
            mapFigure
          )
        }
      >
        {mode === "grid" && (
          <FieldGrid className="mb-3">
            {BOUND_FIELDS.map((f) => {
              const value = boundValue(f.key);
              const notNumber = value.trim() !== "" && value.trim() !== "-" && isNaN(Number(value));
              const outOfOrder = boundOrder.has(f.key) && value.trim() !== "" && !notNumber;
              return (
                <FormField
                  key={f.key}
                  id={`wmm-${f.key}`}
                  label={f.label}
                  description={f.help}
                  unit="°"
                  value={value}
                  onChange={(val) => handleBoundChange(f.key, val)}
                  readOnly={locked}
                  placeholder="0"
                  error={
                    notNumber
                      ? "Enter a number"
                      : outOfOrder
                        ? f.key === "lon1" ? "Must be greater than the min longitude" : "Must be greater than the min latitude"
                        : triedSave && !value.trim()
                          ? "Required"
                          : null
                  }
                />
              );
            })}
          </FieldGrid>
        )}

        <WMMMap
          ref={mapHandleRef}
          mode={mode}
          disabled={locked}
          initialBBox={savedBBox ?? undefined}
          initialLine={savedLine.length > 0 ? savedLine : undefined}
          onBBoxChange={handleBBoxDrawn}
          onLineChange={(pts) => { setLinePoints(pts); setCaptured(false); }}
          onWaypointDragStart={() => {
            // Old interpolation is now invalid
            setCaptured(false);
            setCapturedCoords(null);
            setCoordinates("");
          }}
          onClear={() => {
            setBBox(null);
            setLinePoints([]);
            setCapturedCoords(null);
            setCaptured(false);
            // Clear coordinate values
            updateValue("lon0", "");
            updateValue("lon1", "");
            updateValue("lat0", "");
            updateValue("lat1", "");
            setCoordinates("");
            setCaptured(false);
          }}
          onAvailabilityChange={setMapAvailable}
          keyMissingHelp={
            mode === "line"
              ? "Maps use a free Maptiler key. Add yours to show the basemap. Without one, import the route from a CSV: its points are listed below."
              : undefined
          }
          className={mapAvailable ? "h-[360px] w-full" : "h-[200px] w-full"}
        />

        {mode === "line" && !mapAvailable && (
          <div className="mt-3">
            <RoutePointsTable points={linePoints} />
          </div>
        )}

        {mode === "line" && linePoints.length > 0 && (
          <dl className="mt-2 flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 text-meta text-ink-3">
            <div className="flex items-baseline gap-1.5 whitespace-nowrap">
              <dt>Waypoints</dt>
              <dd className="ui-num text-ink-2">{linePoints.length.toLocaleString("en-GB")}</dd>
            </div>
            {linePoints.length >= 2 && (
              <div className="flex items-baseline gap-1.5 whitespace-nowrap">
                <dt>Length</dt>
                <dd className="ui-num text-ink-2">{lineKm.toFixed(1)} km</dd>
              </div>
            )}
          </dl>
        )}

        {captureRow}

        {/* Grid mode: the captured corners */}
        {mode === "grid" && capturedCoords && capturedCoords.length > 0 && (
          <dl
            className="ui-well mt-3 grid grid-cols-2 gap-x-4 gap-y-1 px-3 py-2"
            data-tip="The corners of the captured area, as longitude and latitude. The grid runs between the min and max corners."
          >
            {[
              { label: "South-west (min)", coord: capturedCoords[0] },
              { label: "South-east", coord: capturedCoords[1] },
              { label: "North-east (max)", coord: capturedCoords[2] },
              { label: "North-west", coord: capturedCoords[3] },
            ].map((item) => (
              <div key={item.label} className="flex min-w-0 items-center justify-between gap-3 py-0.5">
                <dt className="min-w-0 truncate text-label text-ink-2" title={item.label}>{item.label}</dt>
                <dd className="ui-num shrink-0 text-label text-ink">
                  {item.coord.lon}°, {item.coord.lat}°
                </dd>
              </div>
            ))}
          </dl>
        )}
      </FormSection>

      <FormSection title="Settings">
        <FieldGrid>
          {activeParams.map((param) => (
            <ParamField
              key={param.key}
              idPrefix="wmm"
              param={param}
              value={values[param.key]}
              onChange={(val) => updateValue(param.key, val)}
              readOnly={locked}
              flagged={triedSave && (emptyRequired.has(param.key) || invalidNumbers.has(param.key))}
            />
          ))}
        </FieldGrid>
      </FormSection>
    </FormShell>
  );
}

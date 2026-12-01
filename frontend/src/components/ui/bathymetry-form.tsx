/**
 * Bathymetry area: a named box of seabed and coast from the built-in world
 * relief model (NOAA ETOPO 2022, 60 arc-second grid).
 *
 * The depth map previews live as the bounds change — it needs no map key, so
 * it works offline. Bounds can be typed or fitted around a WMM line in the
 * project (a cable route). Run the file as a Bathymetry map for a stored map
 * with the plot tools; the DC route profile samples the same model along its
 * route on its own.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { UnsavedChanges } from "@/components/ui/unsaved-changes";
import {
  FieldGrid,
  FormActions,
  FormField,
  FormSection,
  FormShell,
  NameTagFields,
  isValidTag,
  slugifyTag,
  useDiscardGuard,
  useFormSeed,
} from "@/components/ui/form-shell";
import { Select, toGroup } from "@/components/ui/select";
import { D3Plot, type PlotData } from "@/components/D3Plot";
import { MapFigureButton } from "@/components/ui/map-figure-dialog";
import type { MapSubject } from "@/lib/map-figure";
import { BOUNDS, PREVIEW_NODES, boundProblems, boxAround, parseBound } from "@/lib/bathymetry-area";
import { get, post } from "@/lib/http";
import { fmtNum } from "@/lib/plot-ops";

/** Hover help for the bound fields. */
const BOUND_TIPS: Record<string, string> = {
  lon0: "Western edge of the area, in degrees of longitude from −180 to 180 (east positive)",
  lon1: "Eastern edge of the area, in degrees of longitude from −180 to 180 (east positive)",
  lat0: "Southern edge of the area, in degrees of latitude from −90 to 90 (north positive)",
  lat1: "Northern edge of the area, in degrees of latitude from −90 to 90 (north positive)",
};

export interface BathymetryFileSnapshot {
  name: string;
  tag: string;
  values: Record<string, string>;
}

/** A WMM line in the project the area can be fitted around. */
export interface RouteChoice {
  id: string;
  name: string;
}

interface BathymetryFormProps {
  onClose?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSave?: (data: BathymetryFileSnapshot) => Promise<void> | void;
  existingFile?: BathymetryFileSnapshot;
  readOnly?: boolean;
  /** WMM lines to offer under "Fit to a route". */
  routes?: RouteChoice[];
  /** The `[lon, lat]` points of one of `routes`. */
  getRoute?: (id: string) => Promise<[number, number][]>;
}

interface ReliefInfo {
  available: boolean;
  name?: string;
  citation?: string;
  resolution_arcsec?: number;
}

interface Patch {
  lons: number[];
  lats: number[];
  z: (number | null)[][];
  min_m: number | null;
  max_m: number | null;
}

export function BathymetryForm(props: BathymetryFormProps) {
  const { seed, setSeed, generation, discard } = useFormSeed(props.existingFile);
  return (
    <BathymetryFormBody
      key={generation}
      {...props}
      seed={seed}
      isExisting={!!props.existingFile}
      onSnapshot={setSeed}
      onDiscard={discard}
    />
  );
}

interface BodyProps extends BathymetryFormProps {
  seed?: BathymetryFileSnapshot;
  isExisting: boolean;
  onSnapshot: (saved: BathymetryFileSnapshot) => void;
  onDiscard: () => void;
}

function BathymetryFormBody({
  onClose,
  onDirtyChange,
  onSave,
  seed,
  isExisting,
  onSnapshot,
  onDiscard,
  readOnly = false,
  routes = [],
  getRoute,
}: BodyProps) {
  const [locked, setLocked] = useState(isExisting || readOnly);
  const [name, setName] = useState(seed?.name ?? "");
  const [tag, setTag] = useState(seed?.tag ?? "");
  const [tagTouched, setTagTouched] = useState(!!seed?.tag);
  const initial = useMemo<Record<string, string>>(
    () => ({ lon0: "", lon1: "", lat0: "", lat1: "", ...(seed?.values ?? {}) }),
    [seed],
  );
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [saved, setSaved] = useState({ name: seed?.name ?? "", tag: seed?.tag ?? "", values: initial });
  const [triedSave, setTriedSave] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [fitting, setFitting] = useState(false);
  const [fitError, setFitError] = useState<string | null>(null);

  const problems = useMemo(() => boundProblems(values), [values]);
  const missing = BOUNDS.filter((b) => !(values[b.key] ?? "").trim()).map((b) => b.key);
  const boundsReady = missing.length === 0 && Object.keys(problems).length === 0;
  const canSave = !!name.trim() && isValidTag(tag) && boundsReady;

  const hasChanges =
    name !== saved.name ||
    tag !== saved.tag ||
    BOUNDS.some((b) => (values[b.key] ?? "") !== (saved.values[b.key] ?? ""));

  useEffect(() => {
    onDirtyChange?.(hasChanges);
  }, [hasChanges, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const { requestClose, discardDialog } = useDiscardGuard(hasChanges, onClose);

  /* ── The model, and the live preview ── */
  const [info, setInfo] = useState<ReliefInfo | null>(null);
  useEffect(() => {
    get<ReliefInfo>("/api/bathymetry/info")
      .then(setInfo)
      .catch(() => setInfo({ available: false }));
  }, []);

  const [patch, setPatch] = useState<Patch | null>(null);
  const [patchState, setPatchState] = useState<"idle" | "loading" | "error">("idle");
  const boxKey = boundsReady ? BOUNDS.map((b) => parseBound(values[b.key])).join(",") : "";
  useEffect(() => {
    if (!boxKey || !info?.available) return;
    const [lon0, lon1, lat0, lat1] = boxKey.split(",").map(Number);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setPatchState("loading");
      post<Patch>("/api/bathymetry/patch", {
        lon_min: lon0,
        lon_max: lon1,
        lat_min: lat0,
        lat_max: lat1,
        max_nodes: PREVIEW_NODES,
      })
        .then((p) => {
          if (cancelled) return;
          setPatch(p);
          setPatchState("idle");
        })
        .catch(() => {
          if (!cancelled) setPatchState("error");
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [boxKey, info?.available]);

  const previewPlot = useMemo<PlotData | null>(() => {
    if (!patch || !boxKey) return null;
    return {
      type: "heatmap",
      title: "Seabed and land elevation",
      xlabel: "Longitude (°)",
      ylabel: "Latitude (°)",
      zlabel: "Elevation (m)",
      x: patch.lons,
      y: patch.lats,
      z: patch.z,
      colorscale: "relief",
      zmid: 0,
      zmin: patch.min_m ?? undefined,
      zmax: patch.max_m ?? undefined,
    };
  }, [patch, boxKey]);

  const mapSubject = useMemo<MapSubject | null>(() => {
    if (!boxKey) return null;
    const [lon0, lon1, lat0, lat1] = boxKey.split(",").map(Number);
    return { kind: "area", lon0, lon1, lat0, lat1 };
  }, [boxKey]);

  /* ── Fit around a route ── */
  const fitTo = useCallback(
    async (id: string) => {
      if (!getRoute) return;
      setFitting(true);
      setFitError(null);
      try {
        const box = boxAround(await getRoute(id));
        if (!box) throw new Error("That route has fewer than two points");
        setValues((prev) => ({ ...prev, ...box }));
      } catch (e) {
        setFitError(e instanceof Error ? e.message : String(e));
      } finally {
        setFitting(false);
      }
    },
    [getRoute],
  );

  /* ── Save ── */
  const handleSave = async () => {
    setTriedSave(true);
    if (!canSave) {
      setSaveError(true);
      setTimeout(() => setSaveError(false), 2000);
      return;
    }
    setIsSaving(true);
    const snapshot = { name, tag, values: { ...values, source: "global" } };
    try {
      await onSave?.(snapshot);
      setSaved({ name, tag, values: { ...values } });
      onSnapshot(snapshot);
      setSaveSuccess(true);
      setTriedSave(false);
      setTimeout(() => setSaveSuccess(false), 2000);
    } catch (err) {
      console.error("Bathymetry save failed:", err);
      setSaveError(true);
      setTimeout(() => setSaveError(false), 2000);
    } finally {
      setIsSaving(false);
    }
  };

  const handleClear = () => {
    setName("");
    setTag("");
    setTagTouched(false);
    setValues({ lon0: "", lon1: "", lat0: "", lat1: "" });
    setTriedSave(false);
  };

  const resolution = info?.resolution_arcsec;
  const sourceLine = info?.available
    ? `${info.name}${resolution ? `, a ${fmtNum(resolution, 3)} arc-second grid (about ${fmtNum((resolution / 3600) * 111.2, 2)} km)` : ""}`
    : null;

  return (
    <FormShell
      title={name.trim() || (isExisting ? "Untitled bathymetry area" : "New bathymetry area")}
      chip="Bathymetry"
      onClose={requestClose}
      closeLabel="Close the bathymetry area"
      meta={
        <>
          {tag && <span className="ui-num shrink-0 text-ink-3" data-tip="This file's tag. Batches and runs refer to the file by it.">@{tag}</span>}
          {readOnly && <span className="shrink-0">View only</span>}
          <UnsavedChanges
            dirty={hasChanges && !locked}
            isSaving={isSaving}
            success={saveSuccess}
            error={saveError}
            errorLabel={!boundsReady ? "Give all four bounds, in order" : "Fill in the required fields"}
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
          onSave={() => void handleSave()}
          onClear={handleClear}
        />
      }
    >
      {discardDialog}

      <FormSection title="File">
        <NameTagFields
          idPrefix="bathymetry"
          name={name}
          tag={tag}
          onNameChange={(next) => {
            setName(next);
            if (!tagTouched) setTag(slugifyTag(next));
          }}
          onTagChange={(next) => {
            setTagTouched(true);
            setTag(next);
          }}
          disabled={locked}
          showErrors={triedSave}
          namePlaceholder="For example, North Sea seabed"
        />
      </FormSection>

      <FormSection
        title="Area"
        help={
          locked
            ? "The area the seabed is shown for."
            : "Type the bounds in degrees, or fit them around a route in this project."
        }
        action={
          !locked && routes.length > 0 ? (
            <Select
              id="bathymetry-fit"
              size="sm"
              className="w-56"
              aria-label="Fit the area around a route"
              placeholder={fitting ? "Fitting…" : "Fit to a route…"}
              value={undefined}
              onValueChange={(id) => void fitTo(id)}
              groups={toGroup(routes.map((r) => ({ value: r.id, label: r.name })))}
              disabled={fitting}
              tip="Set the four bounds to a box around a WMM line in this project, with a margin of a tenth of its size"
            />
          ) : undefined
        }
      >
        <FieldGrid>
          {BOUNDS.map((b) => (
            <FormField
              key={b.key}
              id={`bathymetry-${b.key}`}
              label={b.label}
              unit="°"
              value={values[b.key] ?? ""}
              onChange={(v) => setValues((prev) => ({ ...prev, [b.key]: v }))}
              readOnly={locked}
              placeholder="0"
              tip={BOUND_TIPS[b.key]}
              error={problems[b.key] ?? (triedSave && !(values[b.key] ?? "").trim() ? "Required" : null)}
            />
          ))}
        </FieldGrid>
        {fitError && <p className="mt-2 text-body text-alert">{fitError}</p>}
      </FormSection>

      <FormSection
        title="Seabed"
        help={sourceLine ? `From ${sourceLine}. Negative is below sea level.` : undefined}
        action={
          <MapFigureButton
            subject={mapSubject}
            name={name.trim() || "Bathymetry area"}
            disabledTip="Give the four bounds first, then make a map of the area"
          />
        }
      >
        {info && !info.available ? (
          <p className="ui-help">
            No bathymetry is installed in this copy of the app. Build it with
            backend/tools/build_relief.py (see the README).
          </p>
        ) : !boundsReady ? (
          <p className="ui-help">Give the four bounds to see the seabed here.</p>
        ) : patchState === "error" ? (
          <p className="text-body text-alert">The seabed could not be loaded for this area.</p>
        ) : previewPlot ? (
          <>
            <div className="-mx-4 border-y border-rule">
              <D3Plot data={previewPlot} />
            </div>
            <p
              className="ui-meta mt-2 truncate"
              title={`Lowest ${patch?.min_m} m, highest ${patch?.max_m} m`}
              data-tip="Elevation range over the area. Negative values are below sea level."
            >
              Lowest <span className="ui-num text-ink-2">{fmtNum(patch?.min_m ?? NaN, 5)} m</span>, highest{" "}
              <span className="ui-num text-ink-2">{fmtNum(patch?.max_m ?? NaN, 5)} m</span>
              {patchState === "loading" && "; Updating…"}
            </p>
          </>
        ) : (
          <div className="flex items-center gap-2 text-body text-ink-2">
            <Loader2 className="h-4 w-4 animate-spin text-ink-3" /> Loading the seabed…
          </div>
        )}
        {info?.citation && (
          <p className="ui-help mt-2 max-w-[80ch]" title={info.citation}>
            {info.citation}
          </p>
        )}
      </FormSection>
    </FormShell>
  );
}

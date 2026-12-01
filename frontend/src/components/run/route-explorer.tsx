/**
 * Route explorer: a DC route profile's whole route at once.
 *
 * The corridor map — distance along the route against offset across the
 * cable — shows where along the route the field is disturbed, and by how
 * much. A position chosen on it (a click, the slider or Play) drives the rest:
 * the cross-section at that point, the route map, the 3D view or a
 * true-scale close-up, and the cursor on the profiles. The cross-section is computed here with the
 * backend's own formulas (`lib/route-field.ts`, pinned by a parity test) on
 * the same graded polar mesh as a stored cross-section map, so moving along
 * the route is instant, agrees with the corridor maps, and the conductors stay
 * round at any zoom.
 * "Open as a cross-section run" turns the chosen point into a full DC
 * cross-section run with every map and tool. "Pin as A" keeps a point to
 * compare the chosen one (B) with: the comparison opens in a pop-up with the
 * plots at both points and their difference.
 *
 * Every stored plot of the run is shown here — the corridor maps behind the
 * Level and Quantity switches, the profiles as strips — with the same plot
 * tools as the gallery, which leaves them out (`lib/route-explorer-plan.ts`).
 */

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GitCompare, Loader2, MapPin, Pause, Play, SlidersHorizontal, SquareArrowOutUpRight, X } from "lucide-react";
import { D3Plot, type PlotData, type ViewState } from "@/components/D3Plot";
import { FigureEditor } from "@/components/plot/figure/figure-editor";
import type { ColorView } from "@/components/run/route-closeup";
import { RouteCompare } from "@/components/run/route-compare";
import { RouteMap } from "@/components/run/route-map";
import { RouteSummary } from "@/components/run/route-summary";
import { RunPlotCard } from "@/components/run/run-plot-card";
import type { PlotCardToolProps, PlotToolKit } from "@/components/run/run-plots-tab";
import { TOKENS } from "@/components/plot/theme";
import { defaultOptions, getAnalysis } from "@/lib/analyses";
import { post } from "@/lib/http";
import { fmtNum } from "@/lib/plot-ops";
import { createRun } from "@/lib/runs";
import {
  prepareFrame,
  routeAt,
  sectionField,
  sectionValues,
  type Conductor,
} from "@/lib/route-field";
import {
  MAP_UNITS,
  QUANTITIES,
  hasSensorLevel,
  hasSurfaceLevel,
  levelQuantities,
  sectionWindow,
  steppedHeight,
  stripsFor,
  type Level,
} from "@/lib/route-explorer-plan";
import { EARTH_RADIUS_KM, RELIEF_SPACING_KM, type TerrainGrid } from "@/lib/route-3d-geometry";
import { headingRose, rosePlot, type RoseLevel } from "@/lib/route-heading-rose";
import { isBatchSnapshot } from "@/lib/run-snapshot";
import { displayValue } from "@/lib/unit-prefs";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import { cn } from "@/lib/utils";
import { routeExplorerInfo, routePoints, routeSummary, type FileSnapshot, type Run } from "@/types/runs";

const Route3D = lazy(() => import("@/components/run/route-3d"));
const RouteCloseUp = lazy(() => import("@/components/run/route-closeup"));

type RouteView = "map" | "3d" | "closeup" | "headings";

const INSTALLATION: Record<string, string> = { buried: "Buried", surface: "Surface-laid", berm: "Rock berm" };

/** What each quantity on the Quantity switch shows. */
const QUANTITY_TIPS: Record<string, string> = {
  angle: "Show how far the cable turns the field's direction away from the Earth's own, in degrees.",
  strength: "Show how much stronger or weaker the total field is than the Earth's alone, as a ratio on a log scale.",
  deviation: "Show how far a compass needle is turned by the cable, in degrees. Positive is towards east.",
  cable: "Show the cable's own magnetic field at this level, without the Earth's field.",
  anomaly: "Show the change in total field strength the cable causes, in nT. A total-field magnetometer records this.",
};

/** What each value in the chosen point's readout means. */
const READOUT_TIPS: Record<string, string> = {
  Distance: "How far the chosen point is along the route, measured from its start.",
  Position: "Latitude and longitude of the chosen point.",
  Depth: "Water depth at the chosen point, from the seabed relief or the run's fixed depth.",
  Heading: "The cable's heading at this point, in degrees clockwise from true north.",
  Inclination: "How steeply the cable rises or falls along the route here (β). Positive means the seabed rises ahead.",
  Installation: "How the cable is laid here: buried (depth to its centre), on the seabed, or under a rock berm (cover depth).",
  "Earth's field": "Strength of the Earth's magnetic field here, from the World Magnetic Model at the run's date.",
};

/** The same colour choices (palette, range, log) as before, or not. */
function sameColor(a: ColorView | null, b: ColorView): boolean {
  if (!a) return false;
  const ra = a.colorRange;
  const rb = b.colorRange;
  const sameRange = ra === rb || (!!ra && !!rb && ra[0] === rb[0] && ra[1] === rb[1]);
  return a.colorscale === b.colorscale && a.logColor === b.logColor && sameRange;
}

function Loading({ text }: { text: string }) {
  return (
    <div className="flex items-center justify-center gap-2 text-body text-ink-2" style={{ height: PANEL_BODY }}>
      <Loader2 className="h-4 w-4 animate-spin text-ink-3" /> {text}
    </div>
  );
}

/** How long Play takes to travel the whole route. */
const PLAY_SECONDS = 24;
/**
 * Height of the cross-section panel and of the map / 3D panel beside it, below
 * their headers, so the two line up whichever view is open.
 */
const PANEL_BODY = 500;
/** Height of each profile strip, header included. */
const STRIP_HEIGHT = 290;
/** Height of the corridor map's plot surface. */
const CORRIDOR_HEIGHT = 280;
/** The map's readout strip and the 3D view's toolbar and legend strip (px). */
const MAP_STRIP = 32;
const VIEW3D_CHROME = 44 + 32;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; disabled?: boolean; title?: string; tip?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="ui-segmented h-8">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          disabled={o.disabled}
          title={o.title ?? o.label}
          data-tip={o.tip}
          onClick={() => onChange(o.value)}
          className="ui-segment h-full"
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The threshold line drawn on the cross-section, and what it means. */
interface Isoline {
  z: (number | null)[][];
  level: number;
  label: string;
  note: string;
}

export interface RouteExplorerProps {
  run: Run;
  projectId: string;
  /** Opens a run the explorer created (the cross-section at the chosen point). */
  onOpenRun?: (run: Run) => void;
  /** The plots (colour scale applied) and the plot tools, from the Plots tab. */
  kit?: PlotToolKit;
}

export function RouteExplorer({ run, projectId, onOpenRun, kit }: RouteExplorerProps) {
  const explorer = useMemo(() => routeExplorerInfo(run.results), [run.results]);
  const points = useMemo(() => routePoints(run.results) ?? [], [run.results]);
  const plots = useMemo(() => kit?.plots ?? run.plots ?? {}, [kit?.plots, run.plots]);
  const totalM = useMemo(() => {
    const last = points[points.length - 1]?.distance_m;
    return finite(last) ? last : 0;
  }, [points]);

  const unitPrefs = useUnitPrefs();
  const hasSurface = !!explorer && hasSurfaceLevel(explorer, plots);
  const hasSensor = !!explorer && hasSensorLevel(explorer, plots);
  const [level, setLevel] = useState<Level>("seabed");
  const [picked, setPicked] = useState<Record<Level, string>>({
    seabed: "seabed_angle",
    surface: "surface_deviation",
    sensor: "sensor_deviation",
  });
  const quantity =
    QUANTITIES.find((q) => q.id === picked[level] && plots[q.plot]) ??
    QUANTITIES.find((q) => q.level === level && plots[q.plot]) ??
    QUANTITIES[0];
  const corridor: PlotData | null = plots[quantity.plot] ?? null;

  /* Start where the seabed is disturbed most: the most telling place on the route. */
  const [distanceM, setDistanceM] = useState(() => {
    const at = (run.results as Record<string, unknown> | null)?.seabed_max_angle_at_km;
    return finite(at) ? at * 1000 : 0;
  });
  const [playing, setPlaying] = useState(false);
  /* A point pinned to compare the chosen one with, and whether the comparison is open. */
  const [pinnedM, setPinnedM] = useState<number | null>(null);
  const [comparing, setComparing] = useState(false);
  const [view, setView] = useState<RouteView>("map");
  /* Once opened, the 3D views stay mounted while hidden, so their cameras keep. */
  const [opened3d, setOpened3d] = useState(false);
  const [openedCloseUp, setOpenedCloseUp] = useState(false);
  useEffect(() => {
    if (view === "3d") setOpened3d(true);
    if (view === "closeup") setOpenedCloseUp(true);
  }, [view]);
  const openCloseUp = useCallback(() => setView("closeup"), []);
  /* The 2D section's colour choices, so the close-up colours alike. */
  const [sectionColor, setSectionColor] = useState<ColorView | null>(null);
  /* …and the whole view, which a figure of the section starts from. */
  const sectionViewRef = useRef<ViewState | null>(null);
  const [sectionFigure, setSectionFigure] = useState(false);
  const onSectionView = useCallback((v: ViewState) => {
    sectionViewRef.current = v;
    const next: ColorView = { colorscale: v.colorscale, colorRange: v.colorRange, logColor: v.logColor };
    setSectionColor((prev) => (sameColor(prev, next) ? prev : next));
  }, []);

  const at = useMemo(() => routeAt(points, distanceM), [points, distanceM]);

  /* ── Play ── */
  const frameRef = useRef<number | null>(null);
  useEffect(() => {
    if (!playing || totalM <= 0) return;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      let stop = false;
      setDistanceM((d) => {
        const next = d + (totalM / PLAY_SECONDS) * dt;
        if (next >= totalM) {
          stop = true;
          return totalM;
        }
        return next;
      });
      if (stop) {
        setPlaying(false);
        return;
      }
      frameRef.current = requestAnimationFrame(tick);
    };
    frameRef.current = requestAnimationFrame(tick);
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    };
  }, [playing, totalM]);

  const togglePlay = () => {
    if (!playing && distanceM >= totalM) setDistanceM(0);
    setPlaying((p) => !p);
  };

  /* ── The cross-section at the chosen point ── */
  const layout = useMemo(() => (explorer?.layout ?? []) as Conductor[], [explorer]);
  const seabedHalfWidth = explorer?.seabed_half_width_m ?? 10;
  // The sea surface is drawn at the surface and sensor levels; the level's
  // own height frames the window.
  const surfaceHeight = level !== "seabed" ? (at?.surfaceHeightM ?? null) : null;
  const sensorHeight = level === "sensor" ? (at?.sensorHeightM ?? null) : null;
  const levelHeight = level === "surface" ? surfaceHeight : sensorHeight;
  const onLand = level !== "seabed" && at !== null && levelHeight === null;
  // Where the installation varies, the seabed window is sized for the highest
  // seabed line on the route, so it stays put along it.
  const seabedTop = useMemo(() => {
    const levels = points.map((p) => p.seabed_level_m).filter(finite);
    return explorer?.variable_cover && levels.length > 0 ? Math.max(...levels) : (explorer?.seabed_y_m ?? 0);
  }, [points, explorer]);
  // Keyed on the stepped height the window is sized from, so the window — and
  // the mesh built on it — only changes when the water depth crosses a step.
  const levelStep = levelHeight === null ? null : steppedHeight(levelHeight);
  const windowSpec = useMemo(
    () => sectionWindow(level, seabedHalfWidth, seabedTop, levelStep),
    [level, seabedHalfWidth, seabedTop, levelStep],
  );
  // The cable's own field on the mesh depends only on the window, so moving
  // along the route re-evaluates just the chosen quantity at each node.
  const field = useMemo(
    () => (explorer && layout.length > 0 && !onLand ? sectionField(layout, explorer.current_A, windowSpec) : null),
    [explorer, layout, onLand, windowSpec],
  );
  const sectionZ = useMemo(
    () => (field && at ? sectionValues(field, prepareFrame(at.frame), quantity.quantity) : null),
    [field, at, quantity.quantity],
  );

  /* The threshold that defines the disturbed width, drawn on the section: a
     direction change of the level's threshold, or that much compass deviation
     either way (one line on |deviation|). */
  const threshold = explorer?.angle_threshold_deg ?? 1;
  const isoline = useMemo<Isoline | null>(() => {
    if (!sectionZ) return null;
    const degrees = `${fmtNum(threshold, 3)}°`;
    if (quantity.quantity === "angle") {
      return {
        z: sectionZ,
        level: threshold,
        label: `${degrees} direction change`,
        note: `Line: ${degrees} direction change, the edge of the disturbed width`,
      };
    }
    if (quantity.quantity === "deviation") {
      return {
        z: sectionZ.map((row) => row.map((v) => (v === null ? null : Math.abs(v)))),
        level: threshold,
        label: `±${degrees} compass deviation`,
        note: `Line: ±${degrees} compass deviation`,
      };
    }
    return null;
  }, [sectionZ, quantity.quantity, threshold]);

  const sectionPlot = useMemo<PlotData | null>(() => {
    if (!field || !sectionZ || !corridor || !explorer) return null;
    const { mesh, window: w } = field;
    const shapes: NonNullable<PlotData["shapes"]> = layout.map(([cx, cy, , r]) => ({ type: "circle", cx, cy, r }));
    const seabedLine = at?.seabedLevelM ?? explorer.seabed_y_m;
    shapes.push({ type: "hline", y: seabedLine, label: at?.coverKind === "berm" ? "Top of the rock" : "Seabed" });
    if (surfaceHeight !== null) shapes.push({ type: "hline", y: surfaceHeight, label: "Sea surface" });
    if (sensorHeight !== null) shapes.push({ type: "hline", y: sensorHeight, label: "Sensor level" });
    return {
      type: "heatmap",
      title: `${quantity.label} across the cable`,
      subtitle: `${mesh.nr} × ${mesh.nth} mesh`,
      xlabel: "x (m)",
      ylabel: "y (m)",
      mesh: "polar",
      polar_mesh: { center: [mesh.cx, mesh.cy], r: mesh.r, theta: mesh.thetaDeg },
      x: [w.x0, w.x1],
      y: [w.y0, w.y1],
      z: sectionZ,
      zlabel: corridor.zlabel,
      colorscale: corridor.colorscale,
      zmin: corridor.zmin,
      zmax: corridor.zmax,
      shapes,
      ...(isoline ? { isolines: [{ z: isoline.z, level: isoline.level, label: isoline.label }] } : {}),
    };
  }, [field, sectionZ, corridor, explorer, layout, at, surfaceHeight, sensorHeight, quantity.label, isoline]);

  /* ── The route map ── */
  const mapPoints = useMemo(
    () =>
      points
        .filter((p) => finite(p.lon) && finite(p.lat))
        .map((p) => {
          const v = p[quantity.mapKey];
          return { lon: p.lon, lat: p.lat, value: finite(v) ? v : null };
        }),
    [points, quantity.mapKey],
  );
  const pickIndex = useCallback(
    (index: number) => {
      const d = points[index]?.distance_m;
      if (finite(d)) {
        setPlaying(false);
        setDistanceM(d);
      }
    },
    [points],
  );
  const pickKm = useCallback(
    (km: number) => {
      setPlaying(false);
      setDistanceM(Math.max(0, Math.min(totalM, km * 1000)));
    },
    [totalM],
  );
  const pickMetres = useCallback(
    (m: number) => {
      setPlaying(false);
      setDistanceM(Math.max(0, Math.min(totalM, m)));
    },
    [totalM],
  );

  /* ── Terrain for the 3D view (fetched the first time it opens) ── */
  const [terrain, setTerrain] = useState<TerrainGrid | null>(null);
  const [terrainState, setTerrainState] = useState<"idle" | "loading" | "missing" | "ready">("idle");
  useEffect(() => {
    if (view !== "3d" || terrainState !== "idle" || !explorer) return;
    const [lon0, lat0, lon1, lat1] = explorer.route_bbox;
    const padLat = Math.max(0.2, 0.12 * (lat1 - lat0));
    const padLon = Math.max(0.3, 0.12 * (lon1 - lon0));
    // As many nodes as the relief model holds across the box (one every
    // ~1.85 km), within limits that keep the download and the mesh small.
    const kmPerDeg = (EARTH_RADIUS_KM * Math.PI) / 180;
    const boxKm = Math.max(
      (lon1 - lon0 + 2 * padLon) * kmPerDeg * Math.cos(((lat0 + lat1) / 2) * (Math.PI / 180)),
      (lat1 - lat0 + 2 * padLat) * kmPerDeg,
    );
    const maxNodes = Math.max(128, Math.min(512, Math.ceil(boxKm / RELIEF_SPACING_KM) + 1));
    setTerrainState("loading");
    post<TerrainGrid>("/api/bathymetry/patch", {
      lon_min: lon0 - padLon,
      lon_max: lon1 + padLon,
      lat_min: lat0 - padLat,
      lat_max: lat1 + padLat,
      max_nodes: maxNodes,
    })
      .then((grid) => {
        setTerrain(grid);
        setTerrainState("ready");
      })
      .catch(() => setTerrainState("missing"));
  }, [view, terrainState, explorer]);

  /* ── Open the chosen point as a DC cross-section run ── */
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const openCrossSection = useCallback(async () => {
    const snapshot = run.input_snapshot;
    if (!at || !snapshot || isBatchSnapshot(snapshot)) return;
    const km = fmtNum(at.distanceM / 1000, 4);
    const cover: Record<string, string> =
      at.coverKind === "buried" && at.seabedLevelM !== null
        ? { buried: "true", burial_depth: String(Number(at.seabedLevelM.toFixed(4))) }
        : at.coverKind === "surface" || at.coverKind === "berm"
          ? { buried: "false" }
          : {};
    const params: Record<string, string> = {
      ...(snapshot as FileSnapshot).params,
      ...cover,
      cable_angle: String(Number(at.frame.bearingDeg.toFixed(4))),
      cable_slope: String(Number(at.frame.slopeDeg.toFixed(4))),
      B_earth_X: String(Number(at.frame.earthN.toFixed(1))),
      B_earth_Y: String(Number(at.frame.earthE.toFixed(1))),
      B_earth_Z: String(Number(at.frame.earthD.toFixed(1))),
    };
    const input_snapshot: FileSnapshot = { ...(snapshot as FileSnapshot), params };
    const definition = getAnalysis("dc-cross-section");
    const seabedWindow = sectionWindow(
      "seabed",
      explorer?.seabed_half_width_m ?? 2,
      at.seabedLevelM ?? explorer?.seabed_y_m ?? 0,
      null,
    );
    setOpening(true);
    setOpenError(null);
    try {
      const created = await createRun(projectId, {
        name: `${run.name} at ${km} km`,
        input_kind: "file",
        input_id: run.input_id,
        input_label: `${run.input_label} at ${km} km`,
        analysis: "dc-cross-section",
        options: {
          ...defaultOptions(definition, input_snapshot),
          x_min: seabedWindow.x0,
          x_max: seabedWindow.x1,
          y_min: seabedWindow.y0,
          y_max: seabedWindow.y1,
        },
        input_snapshot,
      });
      onOpenRun?.(created);
    } catch (e) {
      setOpenError(e instanceof Error ? e.message : String(e));
    } finally {
      setOpening(false);
    }
  }, [run, at, projectId, explorer, onOpenRun]);

  /* ── The heading rose at the chosen point ── */
  const rose = useMemo(() => {
    if (view !== "headings" || !explorer || !at || layout.length === 0) return null;
    const levels: (RoseLevel & { level: Level })[] = [
      {
        level: "seabed",
        label: "Seabed: direction change",
        y: at.seabedLevelM ?? explorer.seabed_y_m,
        halfWidth: explorer.seabed_half_width_m,
        quantity: "angle",
        color: TOKENS.caution,
      },
    ];
    if (at.surfaceHeightM !== null && explorer.surface_half_width_m) {
      levels.push({
        level: "surface",
        label: "Sea surface: compass deviation",
        y: at.surfaceHeightM,
        halfWidth: explorer.surface_half_width_m,
        quantity: "deviation",
        color: TOKENS.info,
      });
    }
    if (at.sensorHeightM !== null && explorer.sensor_half_width_m) {
      levels.push({
        level: "sensor",
        label: "Sensor level: compass deviation",
        y: at.sensorHeightM,
        halfWidth: explorer.sensor_half_width_m,
        quantity: "deviation",
        color: TOKENS.good,
      });
    }
    const result = headingRose(layout, explorer.current_A, at.frame, levels);
    // One level on the rose: a direction change of ~150° at the seabed and a
    // compass deviation of a thousandth of a degree cannot share a radius.
    const shownIndex = Math.max(0, levels.findIndex((l) => l.level === level));
    const shown = { ...result, curves: [result.curves[shownIndex]] };
    return { result, shownLabel: levels[shownIndex].label, plot: rosePlot(shown, at.frame.bearingDeg, TOKENS.ink) };
  }, [view, explorer, at, layout, level]);

  /* New plot objects only when the level or the run changes: the strips keep
     their zoom and hover while the position moves. */
  const strips = useMemo(() => stripsFor(level, plots), [level, plots]);
  const cursorX = distanceM / 1000;
  const markX = useMemo(() => (pinnedM === null ? null : { x: pinnedM / 1000, label: "A" }), [pinnedM]);
  const pinnedAt = useMemo(() => (pinnedM === null ? null : routeAt(points, pinnedM)), [points, pinnedM]);
  const cardProps = (key: string, plot: PlotData, analyse: boolean): PlotCardToolProps =>
    kit ? kit.toolProps(key, plot, { analyse }) : { plotKey: key, plot, runName: run.name };

  if (!explorer || points.length < 2 || !corridor) return null;

  const quantities = levelQuantities(level, plots);
  const summaryRows = routeSummary(run.results);
  const resultNumber = (key: string) => {
    const v = (run.results as Record<string, unknown> | null)?.[key];
    return finite(v) ? v : null;
  };
  const bbox = `Stored samples: ${points.length.toLocaleString("en-GB")} over ${fmtNum(totalM / 1000, 4)} km`;
  const reliefName = explorer.relief?.name;

  /* The chosen point, as labelled values. */
  const readoutItems: [string, string][] = at
    ? ([
        ["Distance", `${fmtNum(at.distanceM / 1000, 5)} km`],
        ["Position", `${Math.abs(at.lat).toFixed(4)}° ${at.lat >= 0 ? "N" : "S"}, ${Math.abs(at.lon).toFixed(4)}° ${at.lon >= 0 ? "E" : "W"}`],
        at.waterDepthM !== null ? ["Depth", at.waterDepthM > 0 ? `${fmtNum(at.waterDepthM, 4)} m` : "On land"] : null,
        ["Heading", `${fmtNum(at.frame.bearingDeg, 4)}°`],
        ["Inclination", `${at.frame.slopeDeg >= 0 ? "+" : ""}${fmtNum(at.frame.slopeDeg, 3)}°`],
        explorer.variable_cover && at.coverKind
          ? [
              "Installation",
              at.coverKind === "surface"
                ? INSTALLATION.surface
                : `${INSTALLATION[at.coverKind]} ${fmtNum(
                    at.coverKind === "buried" ? (at.seabedLevelM ?? 0) : points[at.nearest]?.cover_m ?? 0,
                    3,
                  )} m`,
            ]
          : null,
        (() => {
          const earth = displayValue(Math.hypot(at.frame.earthN, at.frame.earthE, at.frame.earthD), "nT", unitPrefs);
          return ["Earth's field", `${fmtNum(earth.value, 5)} ${earth.unit}`];
        })(),
      ].filter(Boolean) as [string, string][])
    : [];

  return (
    <section className="ui-card min-w-0 overflow-hidden" aria-label="Route explorer">
      {/* Header */}
      <div className="flex min-h-[60px] flex-wrap items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <h3 className="ui-heading" title="Route explorer">
            Route explorer
          </h3>
          <p className="ui-meta truncate" title={bbox}>
            {bbox}
            {reliefName ? `; Seabed from ${reliefName}` : ""}
          </p>
        </div>
        <Segmented
          label="Level"
          value={level}
          onChange={setLevel}
          options={[
            {
              value: "seabed",
              label: "Seabed",
              tip: "Show the field on the seabed across the cable, where seabed life and buried sensors are.",
            },
            {
              value: "surface",
              label: "Sea surface",
              disabled: !hasSurface,
              title: "Sea surface",
              tip: hasSurface
                ? "Show the field at the sea surface above the cable, where a vessel's compass is."
                : "Needs a water depth, from bathymetry or a fixed depth. Shows the field at the sea surface.",
            },
            ...(hasSensor
              ? [
                  {
                    value: "sensor" as const,
                    label: "Sensor level",
                    title: (run.results as Record<string, unknown> | null)?.sensor_level
                      ? `Sensor level: ${String((run.results as Record<string, unknown>).sensor_level)}`
                      : "Sensor level",
                    tip: "Show the field at the height of the sensor set for this run.",
                  },
                ]
              : []),
          ]}
        />
        <Segmented
          label="Quantity"
          value={quantity.id}
          onChange={(id) => setPicked((p) => ({ ...p, [level]: id }))}
          options={quantities.map((q) => ({ value: q.id, label: q.label, tip: QUANTITY_TIPS[q.quantity] }))}
        />
      </div>

      {/* Corridor */}
      <div className="border-t border-rule">
        <RunPlotCard
          {...cardProps(quantity.plot, corridor, true)}
          variant="flush"
          height={CORRIDOR_HEIGHT}
          plotProps={{ cursorX, markX, onPick: (x) => pickKm(x) }}
        />
      </div>

      {/* Position: play and the slider, then the chosen point's values, each one whole, on as
          many lines as the width needs. */}
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 border-t border-rule bg-sunken px-3 py-2">
        <button
          type="button"
          className="ui-icon-btn shrink-0"
          onClick={togglePlay}
          aria-label={playing ? "Pause" : "Play along the route"}
          title={playing ? "Pause" : "Play along the route"}
          data-tip={
            playing
              ? "Stop moving along the route and keep the point reached."
              : "Move the chosen point along the whole route, updating every view as it goes."
          }
        >
          {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
        </button>
        <input
          type="range"
          min={0}
          max={totalM}
          step={Math.max(1, totalM / 4000)}
          value={distanceM}
          onChange={(e) => pickMetres(Number(e.target.value))}
          aria-label="Position along the route"
          data-tip="Drag to choose a point on the route. The cross-section, map and profiles all follow it."
          data-tip-keys="← →"
          className="w-full min-w-[120px] cursor-pointer"
          style={{ accentColor: TOKENS.signal }}
        />
        <div className="flex shrink-0 items-center gap-2">
          {pinnedM === null ? (
            <button
              type="button"
              className="ui-btn ui-btn-secondary ui-btn-sm"
              onClick={() => setPinnedM(distanceM)}
              disabled={!at}
              data-tip="Pin this point as A, then choose another point to compare it with."
            >
              <MapPin className="h-3.5 w-3.5" aria-hidden />
              Pin as A
            </button>
          ) : (
            <>
              <span
                className="ui-chip inline-flex items-center gap-1 pr-0.5"
                title={`A is pinned at ${fmtNum(pinnedM / 1000, 5)} km`}
                data-tip="The point kept for comparison, marked A on the maps and profiles."
              >
                <span className="ui-num">A at {fmtNum(pinnedM / 1000, 5)} km</span>
                <button
                  type="button"
                  className="ui-icon-btn h-5 w-5"
                  onClick={() => setPinnedM(null)}
                  aria-label="Unpin A"
                  title="Unpin A"
                  data-tip="Forget point A so you can pin a different one."
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              </span>
              <button
                type="button"
                className="ui-btn ui-btn-primary ui-btn-sm"
                onClick={() => {
                  setPlaying(false);
                  setComparing(true);
                }}
                disabled={!at || Math.abs(distanceM - pinnedM) < 1}
                data-tip={
                  Math.abs(distanceM - pinnedM) < 1
                    ? "Choose another point to compare A with, then press this."
                    : `Open the plots at A and at the chosen point B (${fmtNum(distanceM / 1000, 5)} km) side by side, with their difference.`
                }
              >
                <GitCompare className="h-3.5 w-3.5" aria-hidden />
                Compare A and B
              </button>
            </>
          )}
        </div>
        {readoutItems.length > 0 && (
          <dl className="col-start-2 col-end-4 flex min-w-0 flex-wrap items-baseline gap-x-5 gap-y-1 text-label" aria-label="The chosen point">
            {readoutItems.map(([label, value]) => (
              <div key={label} className="flex items-baseline gap-1.5 whitespace-nowrap" data-tip={READOUT_TIPS[label]}>
                <dt className="text-ink-3">{label}</dt>
                <dd className="font-mono tabular-nums text-ink">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      {/* Cross-section and map / 3D */}
      <div className="grid min-w-0 gap-0 border-t border-rule lg:grid-cols-2">
        <div className="min-w-0 border-rule lg:border-r">
          <div className="flex h-14 items-center justify-between gap-3 px-4">
            <div className="min-w-0">
              <h4
                className="ui-label truncate"
                title={at ? `Cross-section at ${fmtNum(at.distanceM / 1000, 5)} km` : "Cross-section"}
              >
                Cross-section at {at ? `${fmtNum(at.distanceM / 1000, 5)} km` : "—"}
              </h4>
              <p className="ui-meta truncate" title={isoline?.note ?? "True scale, metres about the cable centre"}>
                {isoline?.note ?? "True scale, metres about the cable centre"}
              </p>
            </div>
            <button
              type="button"
              className="ui-icon-btn ml-auto shrink-0"
              onClick={() => setSectionFigure(true)}
              disabled={!sectionPlot}
              aria-label="Figure for a report or paper"
              title="Figure for a report or paper"
              data-tip="Make a figure of this cross-section for a report or paper, choosing size, text, scales and colours."
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden />
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-secondary ui-btn-sm shrink-0"
              onClick={() => void openCrossSection()}
              disabled={opening || !at || !run.input_snapshot || isBatchSnapshot(run.input_snapshot)}
              data-tip="Create a full DC cross-section run with this point's Earth field, azimuth and inclination, with every map and tool."
            >
              {opening ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              ) : (
                <SquareArrowOutUpRight className="h-3.5 w-3.5" aria-hidden />
              )}
              Open as a cross-section run
            </button>
          </div>
          <div className="flex flex-col border-t border-rule" style={{ height: PANEL_BODY }}>
            {openError && (
              <p className="shrink-0 truncate px-4 py-2 text-body text-alert" title={openError}>
                {openError}
              </p>
            )}
            {sectionPlot ? (
              <D3Plot
                data={sectionPlot}
                height="fill"
                className="min-h-0 flex-1"
                preserveView
                onViewChange={onSectionView}
              />
            ) : (
              <p className="flex flex-1 items-center justify-center px-4 text-center text-body text-ink-3">
                {onLand
                  ? level === "sensor"
                    ? "The sensor level is not in the water here."
                    : "The route is on land here: there is no sea surface."
                  : "No cross-section here."}
              </p>
            )}
          </div>
        </div>
        <div className="min-w-0">
          <div className="flex h-14 items-center justify-between gap-3 px-4">
            <Segmented
              label="Route view"
              value={view}
              onChange={setView}
              options={[
                { value: "map", label: "Map", tip: "Show the route on a map, coloured by the chosen quantity. Click the route to move there." },
                { value: "3d", label: "3D", tip: "Show the route over the seabed relief in 3D, with the disturbed band drawn along it." },
                { value: "closeup", label: "Close-up", tip: "Show the cable and its field at the chosen point in 3D, at true scale." },
                {
                  value: "headings",
                  label: "Headings",
                  tip: "Show how the disturbance here would change if the cable ran on any other heading.",
                },
              ]}
            />
            {view === "3d" && terrainState === "missing" && (
              <span
                className="ui-meta truncate"
                title="No bathymetry installed"
                data-tip="No bathymetry is installed, so the 3D view shows the route alone."
              >
                No bathymetry installed
              </span>
            )}
          </div>
          <div className={cn("border-t border-rule", view !== "map" && "hidden")}>
            <RouteMap
              points={mapPoints}
              valueLabel={quantity.label}
              unit={MAP_UNITS[quantity.mapKey]}
              height={PANEL_BODY - MAP_STRIP}
              selected={at ? { lon: at.lon, lat: at.lat } : null}
              pinned={pinnedAt ? { lon: pinnedAt.lon, lat: pinnedAt.lat } : null}
              onPick={pickIndex}
            />
          </div>
          {opened3d && (
            <div className={cn("border-t border-rule", view !== "3d" && "hidden")}>
              {terrainState === "loading" ? (
                <Loading text="Loading the seabed…" />
              ) : (
                <Suspense fallback={<Loading text="Loading the 3D view…" />}>
                  <Route3D
                    points={points}
                    explorer={explorer}
                    terrain={terrain}
                    corridor={corridor}
                    level={level === "surface" ? "surface" : "seabed"}
                    distanceM={distanceM}
                    pinnedM={pinnedM}
                    onPick={pickMetres}
                    onCloseUp={openCloseUp}
                    height={PANEL_BODY - VIEW3D_CHROME}
                  />
                </Suspense>
              )}
            </div>
          )}
          {view === "headings" && (
            <div className="flex flex-col border-t border-rule" style={{ height: PANEL_BODY }}>
              {rose ? (
                <>
                  <D3Plot data={rose.plot} height="fill" className="min-h-0 flex-1" toolbar={false} />
                  <dl className="flex shrink-0 flex-wrap gap-x-5 gap-y-1 border-t border-rule px-4 py-2 text-label">
                    {rose.result.curves.map((c) =>
                      c.worst && c.best ? (
                        <div
                          key={c.label}
                          className="flex min-w-0 items-baseline gap-1.5"
                          data-tip={
                            c.label === rose.shownLabel
                              ? "The worst and least disturbance over all headings at this level, and the headings that give them."
                              : "Choose this level above to draw it on the rose."
                          }
                        >
                          <span
                            aria-hidden
                            className="inline-block h-2 w-2 shrink-0 self-center rounded-full"
                            style={{ background: c.label === rose.shownLabel ? c.color : "transparent", boxShadow: `inset 0 0 0 1px ${c.color}` }}
                          />
                          <dt className={cn("truncate", c.label === rose.shownLabel ? "text-ink-2" : "text-ink-3")} title={c.label}>
                            {c.label}
                          </dt>
                          <dd className="ui-num whitespace-nowrap text-ink">
                            Worst {fmtNum(c.worst.value, 3)}° at {fmtNum(c.worst.bearing, 4)}°, least{" "}
                            {fmtNum(c.best.value, 3)}° at {fmtNum(c.best.bearing, 4)}°
                          </dd>
                        </div>
                      ) : null,
                    )}
                  </dl>
                </>
              ) : (
                <p className="flex flex-1 items-center justify-center px-4 text-center text-body text-ink-3">
                  Choose a point on the route.
                </p>
              )}
            </div>
          )}
          {openedCloseUp && (
            <div className={cn("border-t border-rule", view !== "closeup" && "hidden")}>
              <Suspense fallback={<Loading text="Loading the close-up…" />}>
                <RouteCloseUp
                  explorer={explorer}
                  at={at}
                  level={level}
                  quantity={quantity}
                  section={sectionPlot}
                  colorView={sectionColor}
                  surfaceHeight={surfaceHeight}
                  sensorHeight={sensorHeight}
                  threshold={threshold}
                  height={PANEL_BODY - VIEW3D_CHROME}
                />
              </Suspense>
            </div>
          )}
        </div>
      </div>

      {/* Profiles along the route, with the same cursor */}
      {strips.length > 0 && (
        <div className="grid min-w-0 border-t border-rule lg:grid-cols-2">
          {strips.map((strip, i) => (
            <div
              key={strip.key}
              className={cn(
                "min-w-0 border-rule",
                i % 2 === 1 && "lg:border-l",
                i >= 1 && "max-lg:border-t",
                i >= 2 && "border-t",
              )}
            >
              <RunPlotCard
                {...cardProps(strip.key, strip.plot, strip.stored)}
                variant="flush"
                density="compact"
                cardHeight={STRIP_HEIGHT}
                plotProps={{ toolbar: false, cursorX, markX, onPick: (x) => pickKm(x) }}
              />
            </div>
          ))}
        </div>
      )}

      {summaryRows && (
        <RouteSummary
          rows={summaryRows}
          points={points}
          totalSamples={resultNumber("total_points")}
          binKm={resultNumber("summary_bin_km") ?? 1}
          totals={{
            lengthKm: resultNumber("disturbed_length_km"),
            areaM2: resultNumber("disturbed_area_m2"),
            sharePct: resultNumber("disturbed_share_pct"),
          }}
          runName={run.name}
          currentKm={distanceM / 1000}
          onPickKm={pickKm}
        />
      )}

      {sectionFigure && sectionPlot && (
        <FigureEditor
          open
          onClose={() => setSectionFigure(false)}
          plot={{ ...sectionPlot, title: `${sectionPlot.title} at ${fmtNum(distanceM / 1000, 5)} km` }}
          plotKey={`section-${fmtNum(distanceM / 1000, 5)}km`}
          runName={run.name}
          seed={sectionViewRef.current ?? undefined}
        />
      )}

      {comparing && pinnedM !== null && (
        <RouteCompare
          open
          onClose={() => setComparing(false)}
          runName={run.name}
          explorer={explorer}
          points={points}
          aM={pinnedM}
          bM={distanceM}
          level={level === "sensor" ? "seabed" : level}
        />
      )}
    </section>
  );
}

/**
 * Geographic route map.
 *
 * A read-only MapLibre map: the route as a line, one circle per sample
 * coloured by the selected value. The legend and the hover
 * values live in a readout strip under the map (the same instrument strip as
 * the plots) rather than floating over it. It is the first card of the Plots
 * tab for the analyses that produce a geographic path.
 *
 * Deliberately *not* built on `wmm-map.tsx`: that component is an editor
 * (draw a box, drag waypoints) with an imperative handle, and nothing here
 * needs any of it. The dark style URL and the missing-key block are the same,
 * so a packaged build without a Maptiler key degrades identically.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { removeMapWhenSafe } from "@/lib/map-teardown";
import "maplibre-gl/dist/maplibre-gl.css";
import { getMaptilerKey, hasMaptilerKey, mapLoadProblem } from "@/lib/maptiler-key";
import { MapKeySettings } from "@/components/ui/map-key-settings";
import { Select, toGroup } from "@/components/ui/select";
import { fmtNum } from "@/lib/plot-ops";
import { displayValue, unitConversion } from "@/lib/unit-prefs";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import { phraseCase } from "@/lib/text-case";
import { GestureHints } from "@/components/ui/gesture-hints";
import { gestureHint } from "@/lib/gesture-hints";
import { TOKENS } from "@/components/plot/theme";
import { COLORMAP_CHOICES, PopoverHeader, useDismiss } from "@/components/plot/toolbar";
import {
  chosenRange,
  loadRoutePalette,
  parseRangeEnd,
  routeRamp,
  saveRoutePalette,
  scalePosition,
} from "@/lib/route-map-colour";
import { routePoints, type Run, type RunItem, type BatchSummary } from "@/types/runs";
import { isBatchSnapshot } from "@/lib/run-snapshot";
import { MapFigureButton } from "@/components/ui/map-figure-dialog";
import type { MapSubject } from "@/lib/map-figure";

/** Same dark basemap as `wmm-map.tsx`. */
function darkStyleUrl(): string {
  return `https://api.maptiler.com/maps/dataviz-dark/style.json?key=${getMaptilerKey()}`;
}

const LINE_SOURCE = "route-path";
const POINT_SOURCE = "route-samples";
const LINE_LAYER = "route-path-line";
const POINT_LAYER = "route-samples-circles";
const SELECTED_SOURCE = "route-selected";
const SELECTED_LAYER = "route-selected-dot";
const PINNED_SOURCE = "route-pinned";
const PINNED_LAYER = "route-pinned-dot";

/** Samples without a value. */
const NO_VALUE_COLOR = TOKENS.ink3;
/** The chosen position, a pinned one, and the outline of every dot. */
const SELECTED_COLOR = TOKENS.signal;
const PINNED_COLOR = TOKENS.ink;
const OUTLINE_COLOR = TOKENS.abyss;

export interface RouteSample {
  lon: number;
  lat: number;
  value: number | null;
}

/* ── Map ── */

export function RouteMap({
  points,
  valueLabel,
  unit,
  height = 380,
  selected = null,
  pinned = null,
  onPick,
}: {
  points: RouteSample[];
  valueLabel: string;
  unit?: string;
  height?: number;
  /** A chosen position, drawn as a lime dot. */
  selected?: { lon: number; lat: number } | null;
  /** A pinned position to compare with, drawn as a light dot under the chosen one. */
  pinned?: { lon: number; lat: number } | null;
  /** Clicking a sample chooses it (its index in `points`). */
  onPick?: (index: number) => void;
}) {
  /* Values stay stored; the hover readout and the legend show the viewer's units. */
  const prefs = useUnitPrefs();
  const conversion = unitConversion(unit, prefs);
  const shownUnit = conversion ? conversion.unit : unit;
  const shown = (value: number) => fmtNum(conversion ? value * conversion.factor : value, 5);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [ready, setReady] = useState(false);
  const [keyMissing] = useState(() => !hasMaptilerKey());
  /** Why the basemap is not showing (rejected key, offline), or null. */
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [keySettingsOpen, setKeySettingsOpen] = useState(false);
  const [hover, setHover] = useState<RouteSample | null>(null);

  const extent = useMemo(() => {
    const values = points.map((p) => p.value).filter((v): v is number => Number.isFinite(v as number));
    if (values.length === 0) return null;
    return [Math.min(...values), Math.max(...values)] as const;
  }, [points]);

  /* The colour scale: a remembered palette, and a range typed in the viewer's units. */
  const [palette, setPalette] = useState(loadRoutePalette);
  const [minText, setMinText] = useState("");
  const [maxText, setMaxText] = useState("");
  const [colourOpen, setColourOpen] = useState(false);
  const colourRef = useRef<HTMLDivElement>(null);
  const closeColour = useCallback(() => setColourOpen(false), []);
  useEffect(() => {
    setMinText("");
    setMaxText("");
  }, [valueLabel, shownUnit]);

  const factor = conversion ? conversion.factor : 1;
  const typedMin = parseRangeEnd(minText);
  const typedMax = parseRangeEnd(maxText);
  const typedRange = extent
    ? chosenRange(extent, typedMin === null ? null : typedMin / factor, typedMax === null ? null : typedMax / factor)
    : null;
  const rangeLo = typedRange ? typedRange[0] : extent ? extent[0] : 0;
  const rangeHi = typedRange ? typedRange[1] : extent ? extent[1] : 0;
  const rangeProblem = extent !== null && typedRange === null;
  const rangeSet = minText.trim() !== "" || maxText.trim() !== "";

  const colorOf = useMemo(() => {
    if (!extent) return () => NO_VALUE_COLOR;
    return (value: number | null): string =>
      Number.isFinite(value as number)
        ? routeRamp(palette, scalePosition(value as number, rangeLo, rangeHi))
        : NO_VALUE_COLOR;
  }, [extent, palette, rangeLo, rangeHi]);

  /* ── Init once ── */
  useEffect(() => {
    if (!containerRef.current || keyMissing) return;
    let map: maplibregl.Map | null = null;

    /*
     * React StrictMode runs effects twice in development. Creating a MapLibre
     * map and removing it again while its style request is still in flight
     * makes maplibre throw asynchronously ("Cannot read properties of
     * undefined (reading 'projection')"), so the map is only built on the next
     * frame: the throw-away first mount cancels before anything exists.
     */
    const frame = requestAnimationFrame(() => {
      if (!containerRef.current) return;
      map = new maplibregl.Map({
        container: containerRef.current,
        style: darkStyleUrl(),
        center: [0, 50],
        zoom: 3,
        attributionControl: false,
        interactive: true,
      });
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
      map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
      mapRef.current = map;
      let loaded = false;
      map.on("error", (e) => {
        const problem = mapLoadProblem(e.error, !loaded);
        if (problem) setLoadProblem(problem);
      });
      map.on("load", () => {
        loaded = true;
        setLoadProblem(null);
        setReady(true);
      });
    });

    return () => {
      cancelAnimationFrame(frame);
      setReady(false);
      mapRef.current = null;
      if (map) removeMapWhenSafe(map);
    };
  }, [keyMissing]);

  /* ── Data ── */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    const coords: [number, number][] = points.map((p) => [p.lon, p.lat]);
    const line: GeoJSON.Feature = {
      type: "Feature",
      geometry: { type: "LineString", coordinates: coords },
      properties: {},
    };
    const dots: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: points.map((p, index) => ({
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: [p.lon, p.lat] },
        properties: {
          color: colorOf(p.value),
          value: p.value === null ? "" : p.value,
          lon: p.lon,
          lat: p.lat,
          index,
        },
      })),
    };

    const lineSource = map.getSource(LINE_SOURCE) as maplibregl.GeoJSONSource | undefined;
    if (lineSource) {
      lineSource.setData(line);
    } else {
      map.addSource(LINE_SOURCE, { type: "geojson", data: line });
      map.addLayer({
        id: LINE_LAYER,
        type: "line",
        source: LINE_SOURCE,
        paint: { "line-color": TOKENS.ink, "line-width": 1.5, "line-opacity": 0.45 },
      });
    }

    const pointSource = map.getSource(POINT_SOURCE) as maplibregl.GeoJSONSource | undefined;
    if (pointSource) {
      pointSource.setData(dots);
    } else {
      map.addSource(POINT_SOURCE, { type: "geojson", data: dots });
      map.addLayer({
        id: POINT_LAYER,
        type: "circle",
        source: POINT_SOURCE,
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 4, 10, 7],
          "circle-color": ["get", "color"],
          "circle-stroke-width": 1,
          "circle-stroke-color": TOKENS.ink,
          "circle-stroke-opacity": 0.35,
        },
      });
    }

    if (coords.length > 0) {
      const bounds = new maplibregl.LngLatBounds();
      for (const c of coords) bounds.extend(c);
      map.fitBounds(bounds, { padding: 56, duration: 600, maxZoom: 9 });
    }
  }, [ready, points, colorOf]);

  /* ── The chosen position ── */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const data: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: selected
        ? [
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [selected.lon, selected.lat] },
              properties: {},
            },
          ]
        : [],
    };
    const source = map.getSource(SELECTED_SOURCE) as maplibregl.GeoJSONSource | undefined;
    if (source) {
      source.setData(data);
    } else {
      map.addSource(SELECTED_SOURCE, { type: "geojson", data });
      map.addLayer({
        id: SELECTED_LAYER,
        type: "circle",
        source: SELECTED_SOURCE,
        paint: {
          "circle-radius": 7,
          "circle-color": SELECTED_COLOR,
          "circle-stroke-width": 2,
          "circle-stroke-color": OUTLINE_COLOR,
        },
      });
    }
  }, [ready, selected]);

  /* ── A pinned position, under the chosen one ── */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const data: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: pinned
        ? [{ type: "Feature", geometry: { type: "Point", coordinates: [pinned.lon, pinned.lat] }, properties: {} }]
        : [],
    };
    const source = map.getSource(PINNED_SOURCE) as maplibregl.GeoJSONSource | undefined;
    if (source) {
      source.setData(data);
    } else {
      map.addSource(PINNED_SOURCE, { type: "geojson", data });
      map.addLayer(
        {
          id: PINNED_LAYER,
          type: "circle",
          source: PINNED_SOURCE,
          paint: {
            "circle-radius": 7,
            "circle-color": PINNED_COLOR,
            "circle-stroke-width": 2,
            "circle-stroke-color": OUTLINE_COLOR,
          },
        },
        map.getLayer(SELECTED_LAYER) ? SELECTED_LAYER : undefined,
      );
    }
  }, [ready, pinned]);

  /* ── Click to choose a sample ── */
  const onPickRef = useRef(onPick);
  useEffect(() => {
    onPickRef.current = onPick;
  }, [onPick]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const onClick = (e: maplibregl.MapLayerMouseEvent) => {
      const index = Number((e.features?.[0]?.properties as Record<string, unknown> | undefined)?.index);
      if (Number.isInteger(index)) onPickRef.current?.(index);
    };
    map.on("click", POINT_LAYER, onClick);
    return () => {
      map.off("click", POINT_LAYER, onClick);
    };
  }, [ready]);

  /* ── Hover readout ── */
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    const onMove = (e: maplibregl.MapLayerMouseEvent) => {
      const feature = e.features?.[0];
      if (!feature) return;
      const props = feature.properties as Record<string, unknown>;
      const raw = props.value;
      setHover({
        lon: Number(props.lon),
        lat: Number(props.lat),
        value: raw === "" || raw === null || raw === undefined ? null : Number(raw),
      });
      map.getCanvas().style.cursor = "pointer";
    };
    const onLeave = () => {
      setHover(null);
      map.getCanvas().style.cursor = "";
    };

    map.on("mousemove", POINT_LAYER, onMove);
    map.on("mouseleave", POINT_LAYER, onLeave);
    return () => {
      map.off("mousemove", POINT_LAYER, onMove);
      map.off("mouseleave", POINT_LAYER, onLeave);
    };
  }, [ready]);

  const rampStops = useMemo(
    () => Array.from({ length: 12 }, (_, i) => routeRamp(palette, i / 11)).join(", "),
    [palette],
  );

  const hoverText = hover
    ? `Latitude ${hover.lat.toFixed(4)}°, Longitude ${hover.lon.toFixed(4)}°, ${phraseCase(valueLabel)} ${
        hover.value === null ? "—" : `${shown(hover.value)}${shownUnit ? ` ${shownUnit}` : ""}`
      }`
    : "Hover: read a point's position and value";

  return (
    <div className="relative flex min-w-0 flex-col">
      <div
        className="relative overflow-hidden cursor-default [&_canvas]:!cursor-default"
        style={{ height }}
        onMouseLeave={() => setHover(null)}
      >
        <div ref={containerRef} className="h-full w-full" />

        {keyMissing && (
          <div className="absolute inset-0 flex items-center justify-center bg-sunken">
            <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
              <p className="text-heading text-ink">Map key needed</p>
              <p className="ui-help max-w-[44ch]">
                Maps need a free Maptiler API key. Paste yours to enable the basemap.
              </p>
              <button
                type="button"
                onClick={() => setKeySettingsOpen(true)}
                className="ui-btn ui-btn-primary"
                data-tip="Paste a free Maptiler key to show the basemap. It is kept on this computer only."
              >
                Set map key
              </button>
            </div>
          </div>
        )}
        {!keyMissing && loadProblem && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-sunken/95">
            <div className="flex max-w-sm flex-col items-center gap-3 px-6 text-center" role="alert">
              <p className="ui-help max-w-[44ch]">{loadProblem}</p>
              <button
                type="button"
                onClick={() => setKeySettingsOpen(true)}
                className="ui-btn ui-btn-secondary"
                data-tip="Check or replace the Maptiler key the basemap uses."
              >
                Change map key
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Readout strip: hover values left, colour legend right. */}
      <div className="flex h-8 shrink-0 items-center gap-4 border-t border-rule bg-sunken px-3 font-mono text-label">
        <div className="min-w-0 flex-1 truncate" title={hoverText}>
          {hover ? (
            <span className="inline-flex items-baseline gap-4 whitespace-nowrap">
              <span className="inline-flex items-baseline gap-1.5">
                <span className="font-sans text-ink-3">Latitude</span>
                <span className="text-ink tabular-nums">{hover.lat.toFixed(4)}°</span>
              </span>
              <span className="inline-flex items-baseline gap-1.5">
                <span className="font-sans text-ink-3">Longitude</span>
                <span className="text-ink tabular-nums">{hover.lon.toFixed(4)}°</span>
              </span>
              <span className="inline-flex items-baseline gap-1.5">
                <span className="font-sans text-ink-3">{phraseCase(valueLabel)}</span>
                <span className="text-ink tabular-nums">
                  {hover.value === null ? "—" : shown(hover.value)}
                  {shownUnit && hover.value !== null ? ` ${shownUnit}` : ""}
                </span>
              </span>
            </span>
          ) : (
            <GestureHints hints={[gestureHint("Hover", "Read a point's position and value", 1)]} />
          )}
        </div>
        {!keyMissing && extent && (
          <button
            type="button"
            className="-mr-1 flex h-6 shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded px-1 text-ink-2 transition-colors duration-100 hover:bg-raised hover:text-ink"
            aria-expanded={colourOpen}
            aria-haspopup="dialog"
            aria-label="Colour scale"
            title={`${valueLabel}${shownUnit ? ` (${shownUnit})` : ""}: ${shown(rangeLo)} to ${shown(rangeHi)}`}
            data-tip="The colour scale of the route: the lowest value on the left, the highest on the right. Press to change its colours and its range."
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => setColourOpen((open) => !open)}
          >
            <span className="tabular-nums">{shown(rangeLo)}</span>
            <span
              aria-hidden
              className="h-2 w-28 rounded-full"
              style={{ background: `linear-gradient(to right, ${rampStops})` }}
            />
            <span className="tabular-nums">{shown(rangeHi)}</span>
            {shownUnit && <span className="text-ink-3">{shownUnit}</span>}
          </button>
        )}
      </div>

      {colourOpen && extent && (
        <div
          ref={colourRef}
          role="dialog"
          aria-label="Colour scale"
          className="absolute bottom-10 right-2 z-20 w-[264px] rounded-lg border border-rule bg-panel p-3 shadow-pop"
        >
          <RouteColourPanel
            panelRef={colourRef}
            onClose={closeColour}
            palette={palette}
            onPalette={(next) => {
              setPalette(next);
              saveRoutePalette(next);
            }}
            unit={shownUnit}
            automatic={[shown(extent[0]), shown(extent[1])]}
            min={minText}
            max={maxText}
            onMin={setMinText}
            onMax={setMaxText}
            problem={rangeProblem}
            rangeSet={rangeSet}
          />
        </div>
      )}

      <MapKeySettings open={keySettingsOpen} onClose={() => setKeySettingsOpen(false)} />
    </div>
  );
}

/** The route's colours and the values at the two ends of its colour scale. */
function RouteColourPanel({
  panelRef,
  onClose,
  palette,
  onPalette,
  unit,
  automatic,
  min,
  max,
  onMin,
  onMax,
  problem,
  rangeSet,
}: {
  panelRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
  palette: string;
  onPalette: (palette: string) => void;
  unit?: string;
  /** The data's own lowest and highest value, as shown. */
  automatic: [string, string];
  min: string;
  max: string;
  onMin: (text: string) => void;
  onMax: (text: string) => void;
  problem: boolean;
  rangeSet: boolean;
}) {
  useDismiss(panelRef, onClose);
  const suffix = unit ? ` (${unit})` : "";
  return (
    <>
      <PopoverHeader title="Colour scale" onClose={onClose} />
      <div className="space-y-3">
        <Select
          label="Colormap"
          size="sm"
          tip="The colour palette for the route. It changes straight away and is remembered for every route map."
          value={palette}
          onValueChange={onPalette}
          groups={toGroup(COLORMAP_CHOICES)}
        />
        <div className="grid grid-cols-2 gap-2">
          <label className="ui-field">
            <span className="ui-label" title={`Min${suffix}`}>Min{suffix}</span>
            <input
              value={min}
              onChange={(e) => onMin(e.target.value)}
              placeholder={automatic[0]}
              inputMode="decimal"
              aria-invalid={problem || undefined}
              data-tip="The value drawn in the lowest colour. Anything lower takes that colour too. Leave it blank for the lowest value on the route."
              className="ui-input h-7 font-mono text-label"
            />
          </label>
          <label className="ui-field">
            <span className="ui-label" title={`Max${suffix}`}>Max{suffix}</span>
            <input
              value={max}
              onChange={(e) => onMax(e.target.value)}
              placeholder={automatic[1]}
              inputMode="decimal"
              aria-invalid={problem || undefined}
              data-tip="The value drawn in the highest colour. Anything higher takes that colour too. Leave it blank for the highest value on the route."
              className="ui-input h-7 font-mono text-label"
            />
          </label>
        </div>
        {problem && <p className="ui-help text-alert">Max must be greater than min.</p>}
        <div className="flex items-center border-t border-rule pt-3">
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-ghost px-2"
            disabled={!rangeSet}
            data-tip="Set the range back to the lowest and highest value on the route."
            onClick={() => {
              onMin("");
              onMax("");
            }}
          >
            Fit data
          </button>
        </div>
      </div>
    </>
  );
}

/* ── Value selectors per analysis ── */

export interface ValueChoice {
  value: string;
  label: string;
  unit: string;
  pick: (point: Record<string, unknown>) => number | null;
}

export function num(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const WMM_CHOICES: ValueChoice[] = [
  { value: "f", label: "Total intensity F", unit: "nT", pick: (p) => num(p.f) },
  { value: "h", label: "Horizontal intensity H", unit: "nT", pick: (p) => num(p.h) },
  { value: "d", label: "Declination D", unit: "°", pick: (p) => num(p.d) },
  { value: "i", label: "Inclination I", unit: "°", pick: (p) => num(p.i) },
];

/**
 * DC route profiles. "Max perturbation" and "Max cable field" are what earlier
 * route profiles stored; they sit before the Earth field so those runs still
 * open coloured by perturbation.
 */
export const DC_CHOICES: ValueChoice[] = [
  {
    value: "seabed_max_angle_deg",
    label: "Direction change at the seabed",
    unit: "°",
    pick: (p) => num(p.seabed_max_angle_deg),
  },
  {
    value: "surface_max_deviation_deg",
    label: "Compass deviation at the surface",
    unit: "°",
    pick: (p) => num(p.surface_max_deviation_deg),
  },
  { value: "water_depth_m", label: "Water depth", unit: "m", pick: (p) => num(p.water_depth_m) },
  {
    value: "surface_cable_field_nT",
    label: "Cable field at the surface",
    unit: "nT",
    pick: (p) => num(p.surface_cable_field_nT),
  },
  {
    value: "seabed_width_m",
    label: "Disturbed seabed width",
    unit: "m",
    pick: (p) => num(p.seabed_width_m),
  },
  {
    value: "field_angle_deg",
    label: "Cable to horizontal field",
    unit: "°",
    pick: (p) => num(p.field_angle_deg),
  },
  {
    value: "max_perturbation",
    label: "Max perturbation",
    unit: "×",
    pick: (p) => num(p.max_perturbation),
  },
  {
    value: "max_cable_field_uT",
    label: "Max cable field",
    unit: "µT",
    pick: (p) => num(p.max_cable_field_uT),
  },
  { value: "earth_field_nT", label: "Earth field", unit: "nT", pick: (p) => num(p.earth_field_nT) },
  { value: "slope_deg", label: "Cable inclination", unit: "°", pick: (p) => num(p.slope_deg) },
];

/** The choices that have a value somewhere along the route. */
export function availableChoices(choices: ValueChoice[], rows: Record<string, unknown>[]): ValueChoice[] {
  return choices.filter((c) => rows.some((row) => c.pick(row) !== null));
}

const BATCH_CHOICES: ValueChoice[] = [
  { value: "peak_b", label: "Peak |B|", unit: "µT", pick: (p) => num(p.peak_b) },
];

/** Route samples for a location-mode batch: one point per member run. */
function locationBatchPoints(run: Run, items: RunItem[]): Record<string, unknown>[] {
  const snapshot = run.input_snapshot;
  if (!snapshot || !isBatchSnapshot(snapshot) || snapshot.batch_mode !== "location") return [];

  const rows: Record<string, unknown>[] =
    items.length > 0
      ? items.map((item) => ({ ...item.params, peak_b: item.peak_b }))
      : ((run.results as BatchSummary | null)?.series ?? []).map((point) => ({
          ...point.params,
          peak_b: point.peak_b,
        }));

  return rows.filter((row) => num(row.lat) !== null && num(row.lng) !== null);
}

/* ── Card ── */

/**
 * The route map card, or null when this run has no geographic path.
 * Mounted first in the Plots tab.
 */
export function RunRouteMapCard({ run, items }: { run: Run; items: RunItem[] }) {
  const source = useMemo(() => {
    if (run.analysis === "wmm-line-profile" || run.analysis === "dc-route-profile") {
      const points = routePoints(run.results);
      if (!points) return null;
      const rows = points as unknown as Record<string, unknown>[];
      const choices = availableChoices(
        run.analysis === "wmm-line-profile" ? WMM_CHOICES : DC_CHOICES,
        rows,
      );
      if (choices.length === 0) return null;
      return { rows, choices, lonKey: "lon", latKey: "lat" };
    }
    if (run.analysis === "batch-sweep") {
      const rows = locationBatchPoints(run, items);
      if (rows.length === 0) return null;
      return { rows, choices: BATCH_CHOICES, lonKey: "lng", latKey: "lat" };
    }
    return null;
  }, [run, items]);

  const prefs = useUnitPrefs();
  const [choiceValue, setChoiceValue] = useState<string>("");

  const choice = useMemo(() => {
    if (!source) return null;
    return source.choices.find((c) => c.value === choiceValue) ?? source.choices[0];
  }, [source, choiceValue]);

  const points = useMemo<RouteSample[]>(() => {
    if (!source || !choice) return [];
    return source.rows
      .map((row) => ({
        lon: Number(row[source.lonKey]),
        lat: Number(row[source.latKey]),
        value: choice.pick(row),
      }))
      .filter((p) => Number.isFinite(p.lon) && Number.isFinite(p.lat));
  }, [source, choice]);

  const mapSubject = useMemo<MapSubject | null>(() => {
    if (run.analysis === "batch-sweep" || points.length < 2) return null;
    return { kind: "route", points: points.map((p): [number, number] => [p.lon, p.lat]) };
  }, [run.analysis, points]);

  if (!source || !choice || points.length === 0) return null;

  return (
    <div className="ui-card min-w-0 overflow-hidden">
      <div className="flex min-h-[60px] items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <h3 className="ui-heading" title="Route map">
            Route map
          </h3>
          <p className="ui-meta truncate" title={`Coloured by ${choice.label}, at ${points.length.toLocaleString("en-GB")} points`}>
            Coloured by {choice.label}, at {points.length.toLocaleString("en-GB")} points
          </p>
        </div>
        {mapSubject && <MapFigureButton subject={mapSubject} name={run.name} />}
        {source.choices.length > 1 && (
          <Select
            id={`route-map-value-${run.id}`}
            className="w-56 shrink-0"
            size="sm"
            aria-label="Colour points by"
            tip="Choose which value colours the route points on the map."
            value={choice.value}
            onValueChange={setChoiceValue}
            groups={toGroup(
              source.choices.map((c) => ({
                value: c.value,
                label: c.unit ? `${c.label} (${displayValue(1, c.unit, prefs).unit})` : c.label,
              })),
            )}
          />
        )}
      </div>
      <div className="border-t border-rule">
        <RouteMap points={points} valueLabel={choice.label} unit={choice.unit} />
      </div>
    </div>
  );
}

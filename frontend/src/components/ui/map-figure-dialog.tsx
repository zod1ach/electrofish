/**
 * Map figures for a report or a paper: a cable's location, a route or a study
 * area, on one of two maps.
 *
 *   ┌ Map figure ─────────────────────────────────────────────────── ✕ ┐
 *   │ ┌──────────────────────────────────┐  Source                     │
 *   │ │                                  │  Extent                     │
 *   │ │     the map, as it will be       │  Detail, Style              │
 *   │ │     drawn                        │  What to draw               │
 *   │ └──────────────────────────────────┘  (scrolls)                  │
 *   ├──────────────────────────────────────────────────────────────────┤
 *   │ Close                         Open in the figure editor / Save   │
 *   └──────────────────────────────────────────────────────────────────┘
 *
 * The built-in seabed map (NOAA ETOPO 2022, public domain) needs no key and
 * works offline: it is a longitude/latitude plot (`lib/map-figure.ts`) handed
 * to the figure editor for size, resolution and fonts. The online basemap
 * (Maptiler, with a key) is drawn by MapLibre at the image's own pixel size
 * and saved with a scale bar, a north arrow and the attribution its terms
 * require.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Check, ImageDown, Loader2, Map as MapIcon, SlidersHorizontal } from "lucide-react";
import { ModalShell } from "@/components/ui/modal-shell";
import { FieldGrid, FormField, Switch } from "@/components/ui/form-shell";
import { Select, toGroup } from "@/components/ui/select";
import { D3Plot } from "@/components/D3Plot";
import { FigureEditor } from "@/components/plot/figure/figure-editor";
import { drawMapFurniture, drawMapShapesOnCanvas, overlaySizes } from "@/components/plot/figure/map-furniture-draw";
import { MAP_OVERLAY_PRINT } from "@/components/plot/theme";
import { isMapShape } from "@/components/plot/types";
import { BOUNDS, boundProblems, parseBound } from "@/lib/bathymetry-area";
import { get, isApiError, post } from "@/lib/http";
import { removeMapWhenSafe } from "@/lib/map-teardown";
import {
  MAPTILER_ATTRIBUTION,
  getMaptilerKey,
  hasMaptilerKey,
  mapLoadProblem,
  maptilerStyleUrl,
  type MaptilerStyle,
} from "@/lib/maptiler-key";
import {
  DEFAULT_PADDING,
  LOCATION_HALF_SPAN_DEG,
  mapFigureExtent,
  mapFigurePlot,
  mapFigureShapes,
  mapFigureView,
  onlineImageSize,
  type MapExtent,
  type MapFigureOptions,
  type MapSubject,
  type ReliefPatch,
} from "@/lib/map-figure";
import { placeMapFurniture } from "@/lib/figure/map-furniture";
import { DPI_CHOICES, FONT_FAMILIES, SIZE_PRESETS, type FigureSeed } from "@/lib/figure/spec";
import { withDpi } from "@/lib/figure/png";
import { useAdvanced } from "@/lib/project-mode";
import { cn } from "@/lib/utils";

/* ── Entry button ── */

const SUBJECT_NOUN: Record<MapSubject["kind"], string> = {
  location: "cable location",
  route: "route",
  area: "area",
};

/**
 * "Map figure…": opens the dialog for `subject`. Shown in advanced mode only.
 * Disabled, with `disabledTip` saying why, while there is nothing to map.
 */
export function MapFigureButton({
  subject,
  name,
  disabledTip,
  className,
}: {
  subject: MapSubject | null;
  /** The file or run the map is of: the default title and the saved file's name. */
  name: string;
  disabledTip?: string;
  className?: string;
}) {
  const advanced = useAdvanced();
  const [open, setOpen] = useState(false);
  if (!advanced) return null;
  const extent = subject ? mapFigureExtent(subject) : null;
  const ready = !!subject && !!extent;
  const tip = ready
    ? `Make a map of this ${SUBJECT_NOUN[subject.kind]} for a report or paper`
    : (disabledTip ?? "There is nothing to map yet");
  return (
    <>
      <span data-tip={tip} className={cn("inline-flex shrink-0", className)}>
        <button type="button" className="ui-btn ui-btn-secondary ui-btn-sm" onClick={() => setOpen(true)} disabled={!ready}>
          <MapIcon className="h-3.5 w-3.5" aria-hidden />
          Map figure…
        </button>
      </span>
      {open && subject && <MapFigureDialog subject={subject} name={name} onClose={() => setOpen(false)} />}
    </>
  );
}

/* ── Dialog ── */

type Source = "builtin" | "online";
type Detail = 256 | 512 | 1024;

interface ReliefInfo {
  available: boolean;
  name?: string;
  citation?: string;
  resolution_arcsec?: number;
}

const NO_RELIEF =
  "No seabed data is installed in this copy of the app, so the built-in map cannot be drawn. Use the online basemap, or build the data with backend/tools/build_relief.py (see the README).";

const DETAILS: { value: Detail; label: string; tip: string }[] = [
  { value: 256, label: "Standard", tip: "Up to 256 points each way: quick, and enough for a figure a column wide." },
  { value: 512, label: "Fine", tip: "Up to 512 points each way, for a figure two columns wide." },
  { value: 1024, label: "Finest", tip: "Up to 1024 points each way, the most the app draws. Slower to load." },
];

const BASEMAPS: { value: MaptilerStyle; label: string; tip: string }[] = [
  { value: "terrain", label: "Terrain", tip: "An outdoor basemap with relief shading, contours and place names." },
  { value: "satellite", label: "Satellite", tip: "Satellite imagery with place names over it." },
  { value: "dark", label: "Dark", tip: "A plain dark basemap, so the route or area stands out." },
];

export function MapFigureDialog({ subject, name, onClose }: { subject: MapSubject; name: string; onClose: () => void }) {
  /* ── Settings ── */
  const keySet = hasMaptilerKey();
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine !== false));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  const onlineAvailable = keySet && online;
  const [source, setSource] = useState<Source>("builtin");
  const activeSource: Source = source === "online" && !onlineAvailable ? "builtin" : source;

  const [fit, setFit] = useState(true);
  const [padding, setPadding] = useState(DEFAULT_PADDING);
  const [halfSpan, setHalfSpan] = useState(LOCATION_HALF_SPAN_DEG);
  const [typed, setTyped] = useState<Record<string, string>>({ lon0: "", lon1: "", lat0: "", lat1: "" });
  const [detail, setDetail] = useState<Detail>(256);
  const [style, setStyle] = useState<MapFigureOptions["style"]>("relief");
  const [depthContours, setDepthContours] = useState(false);
  const [basemap, setBasemap] = useState<MaptilerStyle>("terrain");
  const [title, setTitle] = useState("");
  const [showTitle, setShowTitle] = useState(true);
  const [draw, setDraw] = useState({ route: true, endpoints: true, waypoints: false, outline: true, location: true, heading: true });
  const [labels, setLabels] = useState({ start: "Start", end: "End", area: "", location: "Cable" });
  const [widthPreset, setWidthPreset] = useState("one-half");
  const [dpi, setDpi] = useState<number>(300);

  const subjectForExtent = useMemo<MapSubject>(
    () => (subject.kind === "location" ? { ...subject, halfSpanDeg: halfSpan } : subject),
    [subject, halfSpan],
  );
  const autoExtent = useMemo(() => mapFigureExtent(subjectForExtent, padding), [subjectForExtent, padding]);
  const typedProblems = useMemo(() => boundProblems(typed), [typed]);
  const typedExtent = useMemo<MapExtent | null>(() => {
    if (Object.keys(typedProblems).length) return null;
    const [lon0, lon1, lat0, lat1] = BOUNDS.map((b) => parseBound(typed[b.key]));
    return [lon0, lon1, lat0, lat1].every(Number.isFinite) ? { lon0, lon1, lat0, lat1 } : null;
  }, [typed, typedProblems]);
  const extent = fit ? autoExtent : typedExtent;
  const extentKey = extent ? [extent.lon0, extent.lon1, extent.lat0, extent.lat1].join(",") : "";

  const switchToTyped = () => {
    if (autoExtent) {
      setTyped({
        lon0: String(autoExtent.lon0),
        lon1: String(autoExtent.lon1),
        lat0: String(autoExtent.lat0),
        lat1: String(autoExtent.lat1),
      });
    }
    setFit(false);
  };

  const options = useMemo<MapFigureOptions>(
    () => ({ style, depthContours, title: title.trim() || name, ...draw, labels }),
    [style, depthContours, title, name, draw, labels],
  );

  /* ── Built-in relief ── */
  const [info, setInfo] = useState<ReliefInfo | null>(null);
  useEffect(() => {
    get<ReliefInfo>("/api/bathymetry/info")
      .then(setInfo)
      .catch(() => setInfo({ available: false }));
  }, []);
  const [patch, setPatch] = useState<ReliefPatch | null>(null);
  const [patchState, setPatchState] = useState<"idle" | "loading" | "missing" | "error">("idle");
  useEffect(() => {
    if (activeSource !== "builtin" || !extentKey || !info?.available) return;
    const [lon0, lon1, lat0, lat1] = extentKey.split(",").map(Number);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setPatchState("loading");
      post<ReliefPatch>("/api/bathymetry/patch", { lon_min: lon0, lon_max: lon1, lat_min: lat0, lat_max: lat1, max_nodes: detail })
        .then((p) => {
          if (cancelled) return;
          setPatch(p);
          setPatchState("idle");
        })
        .catch((e) => {
          if (!cancelled) setPatchState(isApiError(e) && e.status === 503 ? "missing" : "error");
        });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeSource, extentKey, detail, info?.available]);

  const plot = useMemo(() => (patch ? mapFigurePlot(patch, subject, options) : null), [patch, subject, options]);
  const view = useMemo(() => (patch ? mapFigureView(patch, { depthContours }) : null), [patch, depthContours]);
  const seed = useMemo<FigureSeed | undefined>(
    () => (view ? { contours: view.contours, contourLevels: view.contourLevels, contourLabels: view.contourLabels } : undefined),
    [view],
  );
  const [editorOpen, setEditorOpen] = useState(false);

  /* ── Online basemap ── */
  const shapes = useMemo(() => mapFigureShapes(subject, options).filter(isMapShape), [subject, options]);
  const widthMm = SIZE_PRESETS.find((p) => p.id === widthPreset)?.widthMm ?? 140;
  const size = useMemo(() => (extent ? onlineImageSize(widthMm, dpi, extent) : null), [extent, widthMm, dpi]);
  const [status, setStatus] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const [saving, setSaving] = useState(false);
  const fileStem = `${slug(name || "map")}-map`;

  const saveOnline = async () => {
    if (!extent || !size) return;
    setSaving(true);
    setStatus(null);
    try {
      const blob = await renderOnlineMap({
        extent,
        size,
        style: basemap,
        shapes,
        title: showTitle ? options.title ?? "" : "",
      });
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href;
      link.download = `${fileStem}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
      setStatus({ text: `Saved ${fileStem}.png`, tone: "ok" });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : "The map could not be saved.", tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  if (editorOpen && plot) {
    return (
      <FigureEditor
        open
        onClose={() => setEditorOpen(false)}
        plot={plot}
        plotKey="map"
        runName={name || "map"}
        seed={seed}
        initialSpec={{ showSubtitle: true, showTitle }}
      />
    );
  }

  const reliefMissing = info?.available === false || patchState === "missing";
  const onlineTip = !keySet
    ? "Online basemaps need a free Maptiler key. Add one under Map settings to use them."
    : !online
      ? "This computer is offline, so the online basemap cannot load."
      : "A Maptiler basemap with roads, places and shading. It needs an internet connection.";

  return (
    <ModalShell
      open
      onClose={onClose}
      title={`Map figure of ${name || "this " + SUBJECT_NOUN[subject.kind]}`}
      description="Choose the map, the area it shows and what is drawn on it, then make the figure. Nothing in the project is changed."
      size="lg"
      className="h-[94vh] max-h-[94vh] max-w-[min(1440px,96vw)]"
      footer={
        <>
          <button type="button" className="ui-btn ui-btn-ghost mr-auto" data-tip="Close the map figure without saving anything." onClick={onClose}>
            Close
          </button>
          {status && (
            <p
              className={status.tone === "error" ? "min-w-0 truncate text-meta text-alert" : "min-w-0 truncate text-meta text-ink-2"}
              title={status.text}
              role="status"
            >
              {status.tone === "ok" && <Check className="mr-1 inline h-3.5 w-3.5 text-good" aria-hidden />}
              {status.text}
            </p>
          )}
          {activeSource === "builtin" ? (
            <button
              type="button"
              className="ui-btn ui-btn-primary"
              data-tip="Open this map in the figure editor to set its size, resolution and fonts, then save it as a PNG or copy it."
              onClick={() => setEditorOpen(true)}
              disabled={!plot || patchState === "loading"}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden />
              Open in the figure editor
            </button>
          ) : (
            <button
              type="button"
              className="ui-btn ui-btn-primary"
              data-tip="Save the map as a PNG at the width and resolution set here, with its scale bar, north arrow and attribution."
              onClick={() => void saveOnline()}
              disabled={!extent || saving}
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ImageDown className="h-4 w-4" aria-hidden />}
              Save PNG
            </button>
          )}
        </>
      }
    >
      <div className="grid h-full min-h-0 grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(320px,380px)]">
        {/* ── Preview ── */}
        <div className="flex min-h-0 flex-col gap-2">
          <div className="relative flex min-h-[320px] flex-1 items-center justify-center overflow-hidden rounded-md border border-rule bg-sunken">
            {!extent ? (
              <p className="ui-help max-w-[48ch] px-6 text-center">Give four bounds in order to see the map.</p>
            ) : activeSource === "builtin" ? (
              reliefMissing ? (
                <p className="ui-help max-w-[56ch] px-6 text-center">{NO_RELIEF}</p>
              ) : patchState === "error" ? (
                <p className="max-w-[48ch] px-6 text-center text-body text-alert">The seabed could not be loaded for this area.</p>
              ) : plot && view ? (
                <div className={cn("h-full w-full min-h-0 p-2 transition-opacity", patchState === "loading" && "opacity-50")}>
                  <D3Plot key={JSON.stringify(view)} data={plot} height="fill" toolbar={false} readout={false} initialView={view} />
                </div>
              ) : (
                <p className="inline-flex items-center gap-2 text-body text-ink-2">
                  <Loader2 className="h-4 w-4 animate-spin text-ink-3" aria-hidden />
                  Loading the seabed…
                </p>
              )
            ) : (
              size && (
                <OnlinePreview extent={extent} style={basemap} shapes={shapes} aspect={size.cssHeight / size.cssWidth} />
              )
            )}
          </div>
          {activeSource === "builtin" ? (
            <p className="ui-meta min-w-0 truncate" title={info?.citation ?? ""} data-tip="Where the seabed and land heights come from. Cite it with the figure.">
              {info?.available
                ? `Seabed and land from ${info.name ?? "ETOPO 2022"}${info.resolution_arcsec ? `, a ${info.resolution_arcsec} arc-second grid` : ""}`
                : "The built-in map uses NOAA ETOPO 2022, which is in the public domain."}
            </p>
          ) : (
            <p className="ui-meta min-w-0 truncate text-caution" title="Online maps must keep the attribution line when published.">
              Online maps must keep the attribution line when published.
            </p>
          )}
        </div>

        {/* ── Settings ── */}
        <div className="min-h-0 overflow-y-auto pr-2">
          <Section title="Source">
            <div role="group" aria-label="Map source" className="ui-segmented h-8 self-start">
              <button
                type="button"
                aria-pressed={activeSource === "builtin"}
                className="ui-segment h-7"
                data-tip="The built-in seabed and land map from NOAA ETOPO 2022. It needs no key and works offline, and the data are in the public domain."
                onClick={() => setSource("builtin")}
              >
                Built-in seabed map
              </button>
              <span data-tip={onlineTip} className="inline-flex">
                <button
                  type="button"
                  aria-pressed={activeSource === "online"}
                  className="ui-segment h-7"
                  disabled={!onlineAvailable}
                  onClick={() => setSource("online")}
                >
                  Online basemap
                </button>
              </span>
            </div>
          </Section>

          <Section title="Extent">
            <div role="group" aria-label="How the extent is set" className="ui-segmented h-8 self-start">
              <button
                type="button"
                aria-pressed={fit}
                className="ui-segment h-7"
                data-tip="Fit the map round the subject, with the margin set below."
                onClick={() => setFit(true)}
              >
                Fit automatically
              </button>
              <button
                type="button"
                aria-pressed={!fit}
                className="ui-segment h-7"
                data-tip="Type the four edges of the map in degrees."
                onClick={switchToTyped}
              >
                Type the bounds
              </button>
            </div>
            {fit ? (
              subject.kind === "location" ? (
                <Slider
                  label="Box size"
                  tip="How far the map reaches either side of the cable, in degrees of latitude."
                  value={halfSpan}
                  min={0.25}
                  max={5}
                  step={0.25}
                  text={`Each way: ${halfSpan}°`}
                  onChange={setHalfSpan}
                />
              ) : (
                <Slider
                  label="Margin"
                  tip="The space left round the route or area, as a share of its size."
                  value={padding}
                  min={0}
                  max={0.4}
                  step={0.01}
                  text={`Each side: ${Math.round(padding * 100)} %`}
                  onChange={setPadding}
                />
              )
            ) : (
              <FieldGrid>
                {BOUNDS.map((b) => (
                  <FormField
                    key={b.key}
                    id={`map-figure-${b.key}`}
                    label={b.label}
                    unit="°"
                    value={typed[b.key] ?? ""}
                    onChange={(v) => setTyped((prev) => ({ ...prev, [b.key]: v }))}
                    tip={BOUND_TIPS[b.key]}
                    error={typedProblems[b.key] ?? null}
                  />
                ))}
              </FieldGrid>
            )}
            {extent && (
              <p className="ui-meta ui-num min-w-0 truncate" title={extentText(extent)} data-tip="The edges of the map, in degrees.">
                {extentText(extent)}
              </p>
            )}
          </Section>

          {activeSource === "builtin" ? (
            <Section title="Map">
              <Choice
                label="Detail"
                value={detail}
                choices={DETAILS}
                onChange={setDetail}
              />
              <Choice
                label="Style"
                value={style}
                choices={[
                  { value: "relief", label: "Relief", tip: "Depth and height in colour: blues for the sea, greens to stone for the land." },
                  { value: "plain", label: "Plain", tip: "One flat colour for the sea and one for the land, for a clean location map." },
                ]}
                onChange={setStyle}
              />
              <Switch
                label="Depth contours"
                tip="Draw labelled lines at round depths, such as 20, 50 and 100 m."
                checked={depthContours}
                onChange={setDepthContours}
              />
            </Section>
          ) : (
            <Section title="Basemap and size">
              <Choice label="Basemap" value={basemap} choices={BASEMAPS} onChange={setBasemap} />
              <Select
                label="Width"
                tip="The printed width of the image: a journal column or a slide."
                value={widthPreset}
                onValueChange={setWidthPreset}
                groups={toGroup(SIZE_PRESETS.map((p) => ({ value: p.id, label: p.label })))}
              />
              <Choice
                label="Resolution"
                value={dpi}
                choices={DPI_CHOICES.map((d) => ({ value: d as number, label: `${d} dpi`, tip: `${d} dots per inch at the printed width.` }))}
                onChange={setDpi}
              />
              {size && (
                <p
                  className={cn("ui-meta ui-num min-w-0 truncate", size.capped && "text-caution")}
                  title={sizeText(size)}
                  data-tip="The image's size in pixels. Online maps are drawn at most 4096 pixels on the long side; past that the resolution is lowered."
                >
                  {sizeText(size)}
                </p>
              )}
            </Section>
          )}

          <Section title="What to draw">
            {subject.kind === "route" && (
              <>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  <Switch label="Route" tip="Draw the route as a line over a dark edge." checked={draw.route} onChange={(route) => setDraw((d) => ({ ...d, route }))} />
                  <Switch
                    label="Start and end"
                    tip="Mark both ends of the route, with the names below."
                    checked={draw.endpoints}
                    onChange={(endpoints) => setDraw((d) => ({ ...d, endpoints }))}
                  />
                  {(subject.waypoints?.length ?? 0) >= 2 && (
                    <Switch
                      label="Numbered waypoints"
                      tip="Mark every point the route was drawn through, numbered from the start."
                      checked={draw.waypoints}
                      onChange={(waypoints) => setDraw((d) => ({ ...d, waypoints }))}
                    />
                  )}
                </div>
                {draw.endpoints && (
                  <div className="grid grid-cols-2 gap-3">
                    <FormField
                      id="map-figure-start"
                      label="Start label"
                      value={labels.start}
                      mono={false}
                      inputMode="text"
                      tip="The name written by the start of the route. Leave blank for none."
                      onChange={(start) => setLabels((l) => ({ ...l, start }))}
                    />
                    <FormField
                      id="map-figure-end"
                      label="End label"
                      value={labels.end}
                      mono={false}
                      inputMode="text"
                      tip="The name written by the end of the route. Leave blank for none."
                      onChange={(end) => setLabels((l) => ({ ...l, end }))}
                    />
                  </div>
                )}
              </>
            )}
            {subject.kind === "area" && (
              <>
                <Switch
                  label="Area outline"
                  tip="Draw the area as a dashed box."
                  checked={draw.outline}
                  onChange={(outline) => setDraw((d) => ({ ...d, outline }))}
                />
                <FormField
                  id="map-figure-area"
                  label="Area label"
                  value={labels.area}
                  mono={false}
                  inputMode="text"
                  placeholder="None"
                  tip="A name written by the area's outline. Leave blank for none."
                  onChange={(area) => setLabels((l) => ({ ...l, area }))}
                />
              </>
            )}
            {subject.kind === "location" && (
              <>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  <Switch
                    label="Cable location"
                    tip="Mark where the cable lies."
                    checked={draw.location}
                    onChange={(location) => setDraw((d) => ({ ...d, location }))}
                  />
                  {typeof subject.heading === "number" && Number.isFinite(subject.heading) && (
                    <Switch
                      label="Heading"
                      tip="Draw the cable's heading as a short line through the marker."
                      checked={draw.heading}
                      onChange={(heading) => setDraw((d) => ({ ...d, heading }))}
                    />
                  )}
                </div>
                <FormField
                  id="map-figure-location"
                  label="Location label"
                  value={labels.location}
                  mono={false}
                  inputMode="text"
                  tip="The name written by the marker. Leave blank for none."
                  onChange={(location) => setLabels((l) => ({ ...l, location }))}
                />
              </>
            )}
            <div className="flex items-center justify-between gap-3">
              <span className="ui-label">Title</span>
              <Switch
                label="Show"
                tip={activeSource === "online" ? "Write a title above the map in the saved image." : "Start the figure with a title. The figure editor can still turn it off."}
                checked={showTitle}
                onChange={setShowTitle}
              />
            </div>
            {showTitle && (
              <FormField
                id="map-figure-title"
                label="Title text"
                value={title}
                mono={false}
                inputMode="text"
                placeholder={name}
                tip="The figure's title. Leave blank to use the file's name."
                onChange={setTitle}
              />
            )}
          </Section>
        </div>
      </div>
    </ModalShell>
  );
}

/* ── Small parts ── */

const BOUND_TIPS: Record<string, string> = {
  lon0: "Western edge of the map, in degrees of longitude (east positive)",
  lon1: "Eastern edge of the map, in degrees of longitude (east positive)",
  lat0: "Southern edge of the map, in degrees of latitude (north positive)",
  lat1: "Northern edge of the map, in degrees of latitude (north positive)",
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-b border-rule py-4 first:pt-0 last:border-0">
      <h3 className="ui-heading" title={title}>
        {title}
      </h3>
      {children}
    </section>
  );
}

function Choice<T extends string | number>({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: T;
  choices: { value: T; label: string; tip: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="ui-field">
      <span className="ui-label" title={label}>
        {label}
      </span>
      <div role="group" aria-label={label} className="ui-segmented h-8 self-start">
        {choices.map((c) => (
          <button
            key={String(c.value)}
            type="button"
            aria-pressed={value === c.value}
            data-tip={c.tip}
            className="ui-segment h-7"
            onClick={() => onChange(c.value)}
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Slider({
  label,
  tip,
  value,
  min,
  max,
  step,
  text,
  onChange,
}: {
  label: string;
  tip: string;
  value: number;
  min: number;
  max: number;
  step: number;
  text: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="ui-field" data-tip={tip}>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="ui-label" title={label}>
          {label}
        </span>
        <span className="ui-meta ui-num shrink-0">{text}</span>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full cursor-pointer accent-signal"
      />
    </div>
  );
}

function extentText(e: MapExtent): string {
  const f = (v: number) => String(Number(v.toFixed(3)));
  return `Longitude ${f(e.lon0)}° to ${f(e.lon1)}°, latitude ${f(e.lat0)}° to ${f(e.lat1)}°`;
}

function sizeText(s: ReturnType<typeof onlineImageSize>): string {
  return `Image of ${s.width} × ${s.height} px at ${Math.round(s.dpi)} dpi${s.capped ? ", lowered to keep under 4096 px" : ""}`;
}

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "map"
  );
}

/* ── Online basemap ── */

/** Text size on an online map image, in CSS pixels (about 8 pt in print). */
const ONLINE_FONT_PX = 11;
const ONLINE_FONT = FONT_FAMILIES.arial;

/**
 * The route, area and markers, the scale bar, the north arrow and the
 * attribution line, drawn over a MapLibre map in its own CSS pixels.
 */
function paintOnlineOverlay(
  ctx: CanvasRenderingContext2D,
  map: maplibregl.Map,
  width: number,
  height: number,
  shapes: ReturnType<typeof mapFigureShapes>,
): void {
  // On an unrotated web map x depends on longitude only and y on latitude only.
  const centre = map.getCenter();
  drawMapShapesOnCanvas(
    ctx,
    shapes.filter(isMapShape),
    (lon) => map.project([lon, centre.lat]).x,
    (lat) => map.project([centre.lng, lat]).y,
    MAP_OVERLAY_PRINT,
    overlaySizes(ONLINE_FONT_PX, 1.33),
    ONLINE_FONT,
  );
  const b = map.getBounds();
  const furniture = placeMapFurniture({ x: 0, y: 0, w: width, h: height }, [b.getWest(), b.getEast()], [b.getSouth(), b.getNorth()], ONLINE_FONT_PX, {
    scaleBar: true,
    northArrow: true,
  });
  // The scale is right at the middle latitude of a web map; the bar is measured there.
  drawMapFurniture(ctx, furniture, { ink: "#111111", paper: "#FFFFFF", plate: "rgba(255,255,255,0.85)" }, ONLINE_FONT);
  drawAttribution(ctx, width, height);
}

function drawAttribution(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const fs = ONLINE_FONT_PX * 0.85;
  ctx.save();
  ctx.font = `400 ${fs}px ${ONLINE_FONT}`;
  const w = ctx.measureText(MAPTILER_ATTRIBUTION).width;
  const pad = 0.35 * fs;
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.fillRect(width - w - 2 * pad, height - fs - 2 * pad, w + 2 * pad, fs + 2 * pad);
  ctx.fillStyle = "#111111";
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  ctx.fillText(MAPTILER_ATTRIBUTION, width - pad, height - pad);
  ctx.restore();
}

function createMap(container: HTMLElement, style: MaptilerStyle, extent: MapExtent, pixelRatio?: number): maplibregl.Map {
  return new maplibregl.Map({
    container,
    style: maptilerStyleUrl(style, getMaptilerKey()),
    bounds: [
      [extent.lon0, extent.lat0],
      [extent.lon1, extent.lat1],
    ],
    fitBoundsOptions: { padding: 0 },
    interactive: false,
    attributionControl: false,
    fadeDuration: 0,
    canvasContextAttributes: { preserveDrawingBuffer: true },
    ...(pixelRatio ? { pixelRatio } : {}),
  });
}

/** The live preview of the online map, with the same overlays the saved image gets. */
function OnlinePreview({
  extent,
  style,
  shapes,
  aspect,
}: {
  extent: MapExtent;
  style: MaptilerStyle;
  shapes: ReturnType<typeof mapFigureShapes>;
  aspect: number;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [problem, setProblem] = useState<string | null>(null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const margin = 16;
  const fitW = Math.max(0, Math.min(box.w - 2 * margin, (box.h - 2 * margin) / aspect));
  const w = Math.round(fitW);
  const h = Math.round(fitW * aspect);
  const extentKey = [extent.lon0, extent.lon1, extent.lat0, extent.lat1].join(",");

  useEffect(() => {
    const el = mapRef.current;
    if (!el || !(w > 0) || !(h > 0)) return;
    setProblem(null);
    const [lon0, lon1, lat0, lat1] = extentKey.split(",").map(Number);
    const m = createMap(el, style, { lon0, lon1, lat0, lat1 });
    let loaded = false;
    m.on("load", () => {
      loaded = true;
    });
    m.on("error", (e) => {
      const message = mapLoadProblem((e as { error?: unknown }).error, !loaded);
      if (message) setProblem(message);
    });
    setMap(m);
    return () => {
      setMap(null);
      removeMapWhenSafe(m);
    };
  }, [style, extentKey, w, h]);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !map) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    paintOnlineOverlay(ctx, map, w, h, shapes);
  }, [map, w, h, shapes]);

  useEffect(() => {
    if (!map) return;
    paint();
    map.on("render", paint);
    return () => {
      map.off("render", paint);
    };
  }, [map, paint]);

  return (
    <div ref={hostRef} className="flex h-full w-full items-center justify-center">
      {problem ? (
        <p className="max-w-[48ch] px-6 text-center text-body text-alert">{problem}</p>
      ) : (
        w > 0 &&
        h > 0 && (
          <div className="relative shadow-pop" style={{ width: w, height: h }}>
            {/* h-full w-full, never absolute: MapLibre's stylesheet makes the container relative. */}
            <div ref={mapRef} className="h-full w-full" />
            <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute left-0 top-0" style={{ width: w, height: h }} />
          </div>
        )
      )}
    </div>
  );
}

/** How long the basemap may take to load before the save gives up. */
const ONLINE_TIMEOUT_MS = 45_000;

/**
 * Draw the online map at the image's own pixel size, wait for every tile,
 * and compose it with the overlays, the furniture and the attribution (and a
 * title band above when given). The PNG states its resolution.
 */
async function renderOnlineMap({
  extent,
  size,
  style,
  shapes,
  title,
}: {
  extent: MapExtent;
  size: ReturnType<typeof onlineImageSize>;
  style: MaptilerStyle;
  shapes: ReturnType<typeof mapFigureShapes>;
  title: string;
}): Promise<Blob> {
  const host = document.createElement("div");
  // Off screen but laid out, so MapLibre sizes its canvas from it.
  Object.assign(host.style, {
    position: "fixed",
    left: "-20000px",
    top: "0",
    width: `${size.cssWidth}px`,
    height: `${size.cssHeight}px`,
    pointerEvents: "none",
  });
  document.body.appendChild(host);
  const map = createMap(host, style, extent, size.pixelRatio);
  try {
    await new Promise<void>((resolve, reject) => {
      let loaded = false;
      const timer = window.setTimeout(() => reject(new Error("The basemap took too long to load. Try again, or use the built-in map.")), ONLINE_TIMEOUT_MS);
      map.on("load", () => {
        loaded = true;
      });
      map.on("error", (e) => {
        const message = mapLoadProblem((e as { error?: unknown }).error, !loaded);
        if (message) {
          window.clearTimeout(timer);
          reject(new Error(message));
        }
      });
      map.once("idle", () => {
        window.clearTimeout(timer);
        resolve();
      });
    });

    const fs = ONLINE_FONT_PX;
    const band = title.trim() ? Math.round(2.2 * fs) : 0;
    const k = size.width / size.cssWidth;
    const out = document.createElement("canvas");
    out.width = size.width;
    out.height = size.height + Math.round(band * k);
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("Canvas not available");
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(map.getCanvas(), 0, Math.round(band * k), size.width, size.height);
    if (band) {
      ctx.setTransform(k, 0, 0, k, 0, 0);
      ctx.font = `600 ${fs * 1.15}px ${ONLINE_FONT}`;
      ctx.fillStyle = "#111111";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(title.trim(), 0.6 * fs, band / 2, size.cssWidth - 1.2 * fs);
    }
    ctx.setTransform(k, 0, 0, k, 0, Math.round(band * k));
    paintOnlineOverlay(ctx, map, size.cssWidth, size.cssHeight, shapes);

    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("The image could not be encoded.");
    const bytes = withDpi(new Uint8Array(await blob.arrayBuffer()), size.dpi);
    return new Blob([bytes], { type: "image/png" });
  } finally {
    removeMapWhenSafe(map);
    // The map's own teardown may wait for its style; the host goes once it has.
    window.setTimeout(() => host.remove(), 11_000);
  }
}

/**
 * Plot data and interaction types.
 *
 * `PlotData`, `LineSeries` and `PolarSeries` are also re-exported from
 * `components/D3Plot.tsx`, the import path the rest of the app uses.
 *
 * The interaction types (`ViewState`, `PlotAction`, …) are the contract the
 * pure reducer in `view-reducer.ts` implements. Probes, measurement, log
 * scales, the colour panel and legend toggling all go through them.
 */

/* ── Plot data (public API) ─────────────────────────────────────────────── */

export interface CircleShape {
  type: "circle";
  cx: number;
  cy: number;
  r: number;
}

/**
 * A horizontal line across a heatmap at `y` (data units) — the seabed over a
 * buried cable. `label` is drawn at its left end.
 */
export interface HLineShape {
  type: "hline";
  y: number;
  label?: string;
}

/**
 * One conductor core of an AC cable as it crosses the plotted plane.
 * The backend places it where the field puts it — core k at angle
 * φ0_k + Ωz on the helix radius — so it moves with the plane's z.
 */
export interface CoreShape {
  type: "core";
  cx: number;
  cy: number;
  r: number;
  label: string;
}

/**
 * A line through points in data units — a cable route on a longitude/latitude
 * map (`role: "route"`), or any other outline (`role: "outline"`).
 */
export interface PolylineShape {
  type: "polyline";
  points: [number, number][];
  label?: string;
  role?: "route" | "outline";
}

/** A box in data units drawn as a dashed outline: a study area on a map. */
export interface RectShape {
  type: "rect";
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  label?: string;
}

/**
 * A point on a map: a route's start, end or waypoint (`dot`), a cable's
 * location (`cable`, with its heading drawn as a short tick across it when
 * `heading` is given, in degrees clockwise from north) or a named place
 * (`pin`).
 */
export interface MarkerShape {
  type: "marker";
  x: number;
  y: number;
  label?: string;
  symbol?: "dot" | "cable" | "pin";
  heading?: number;
}

export type PlotShape = CircleShape | HLineShape | CoreShape | PolylineShape | RectShape | MarkerShape;

/** The shapes drawn over a map as annotations: routes, areas and markers. */
export type MapShape = PolylineShape | RectShape | MarkerShape;

export function isMapShape(s: PlotShape): s is MapShape {
  return s.type === "polyline" || s.type === "rect" || s.type === "marker";
}

/**
 * "Same values as plot `plot`, times `scale`". The backend sends a map that is
 * a rescaled copy of another (the DC anomaly in nT is the cable field in µT ×
 * 1000) as a reference instead of a second copy; `lib/plot-refs.ts` resolves
 * it to `z` when a run is loaded.
 */
export interface ZRef {
  plot: string;
  scale: number;
}

/**
 * A contour of a *second* quantity drawn over a heatmap at one level, on the
 * heatmap's own grid or mesh — e.g. where the cable's field equals the
 * Earth's, over the log-ratio perturbation map (as in
 * main_code_field_plots.m). `z` may arrive as a `z_ref`.
 */
export interface Isoline {
  z?: (number | null)[][];
  z_ref?: ZRef;
  level: number;
  label?: string;
}

/** The graded polar mesh of a cross-section map (see `lib/polar-mesh.ts`). */
export interface PolarMeshSpec {
  /** Mesh centre (m): the cable axis, or the middle of a DC conductor group. */
  center: [number, number];
  /** Ring radii, ascending (m) — finest at the cable surface. */
  r: number[];
  /** Spoke angles in degrees, uniform on [0, 360). */
  theta: number[];
}

/** One line of a `multi_line` plot. `null` values break the path. */
export interface LineSeries {
  x: number[];
  y: (number | null)[];
  label: string;
  color: string;
  /** A curve beyond the plot's main answer; the basic interface leaves it out. */
  detail?: boolean;
}

/** One curve of a multi-series `polar` plot. */
export interface PolarSeries {
  /** Degrees, 0 = east, increasing counter-clockwise. */
  theta: number[];
  /** Radial values; `null` breaks the curve. */
  r: (number | null)[];
  label: string;
  color: string;
}

export interface PlotData {
  type: "heatmap" | "line" | "multi_line" | "polar";
  title: string;
  xlabel: string;
  ylabel: string;
  /** Secondary line under the title (e.g. "r = 1 m from cable axis"). */
  subtitle?: string;
  /**
   * The text is final and shown as written: it carries names people typed
   * (run names), which the display casing must leave alone.
   */
  verbatim?: boolean;
  /**
   * The values and labels are already in the viewer's preferred units
   * (`lib/unit-prefs.ts`), so converting again leaves them alone.
   */
  displayUnits?: boolean;
  // heatmap
  /** Grid columns — or, for a polar mesh, just the window `[x_min, x_max]`. */
  x?: number[];
  /** Grid rows — or, for a polar mesh, just the window `[y_min, y_max]`. */
  y?: (number | null)[];
  /** `z[row][col]` on a grid; `z[i_theta][i_r]` on a polar mesh. */
  z?: (number | null)[][];
  /** `"polar"`: the values sit on `polar_mesh`, not on an x/y grid. */
  mesh?: "grid" | "polar";
  polar_mesh?: PolarMeshSpec;
  /** `z` sent as a reference to another plot; resolved on load. */
  z_ref?: ZRef;
  zlabel?: string;
  colorscale?: string;
  contour_levels?: number[];
  /**
   * The value a two-sided palette centres on (sea level on a relief map).
   * Without it a signed map on a two-sided palette centres on zero.
   */
  zmid?: number;
  zmin?: number;
  zmax?: number;
  shapes?: PlotShape[];
  isolines?: Isoline[];
  // line
  color?: string;
  /**
   * A y extent the plot spans at least (it still widens to its data), so two
   * line plots read side by side can share one scale.
   */
  y_range?: [number, number];
  // multi_line
  series?: LineSeries[];
  // polar
  /** Degrees, 0 = east, increasing counter-clockwise. */
  theta?: number[];
  /** Radial values; `null` breaks the curve. */
  r?: (number | null)[];
  /** Label for the radial (value) axis. */
  rlabel?: string;
  /**
   * How the angles are labelled. `"bearing"`: as compass bearings (north up,
   * clockwise, N/E/S/W), for data given in the usual θ (0 = east, counter-
   * clockwise) — a bearing b sits at θ = 90° − b.
   */
  angle_axis?: "math" | "bearing";
  polarSeries?: PolarSeries[];
}

/**
 * A shape drawn over a plot in data units, outside its data: where a slice
 * being set up will sample (a line across, a ray, a circle).
 */
export type PlotGuide =
  | { kind: "hline"; y: number }
  | { kind: "vline"; x: number }
  | { kind: "segment"; x0: number; y0: number; x1: number; y1: number }
  | { kind: "circle"; cx: number; cy: number; r: number };

/* ── Interaction ────────────────────────────────────────────────────────── */

/** Toolbar mode group. */
export type Mode = "probe" | "pan" | "box" | "measure";

/** Which domains a `ZOOM` action touches. */
export type ZoomAxes = "xy" | "x" | "y" | "r";

/** A point in data units. */
export interface DataPoint {
  x: number;
  y: number;
}

/** A pinned probe marker, stored in data units so it survives zoom/pan. */
export interface Pin {
  id: number;
  x: number;
  y: number;
  label: string;
}

/** A measurement; `b` is null while the second point is still being placed. */
export interface Measurement {
  a: DataPoint;
  b: DataPoint | null;
}

/** A rectangle in data units (box-zoom drag, unordered corners). */
export interface BoxRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The three base domains of a plot, i.e. the full data extent. */
export interface DataExtents {
  x: [number, number];
  y: [number, number];
  r: [number, number];
}

/**
 * The single source of truth for what a plot shows.
 *
 * `xDomain` / `yDomain` are the cartesian view (data units); `rDomain` is the
 * polar radial view. `baseX` / `baseY` / `baseR` keep the full data extent so
 * `RESET` and the zoom/pan limits can be enforced by a pure
 * reducer, with no access to the data or the DOM.
 */
export interface ViewState {
  xDomain: [number, number];
  yDomain: [number, number];
  rDomain: [number, number];
  /** Full data extent — the 1x zoom level and the `RESET` target. */
  baseX: [number, number];
  baseY: [number, number];
  baseR: [number, number];

  mode: Mode;

  /* Scale flags — toggled from the toolbar. */
  logX: boolean;
  logY: boolean;
  logR: boolean;
  logColor: boolean;

  /* Layer flags — toggled from the toolbar. */
  contours: boolean;
  markers: boolean;

  /** Colormap override; null = the backend's `data.colorscale`. */
  colorscale: string | null;
  /** Colour-range override; null = the backend's `zmin`/`zmax`. */
  colorRange: [number, number] | null;
  /**
   * Contour levels chosen by the viewer, in the units the colour bar shows;
   * null = automatic (see `contourLevelsFor`).
   */
  contourLevels: number[] | null;
  /** Write each contour's value on its line. */
  contourLabels: boolean;

  /** Indices of series hidden via the legend. */
  hiddenSeries: number[];

  pins: Pin[];
  measure: Measurement | null;
  /** The live box-zoom rectangle while dragging, in data units. */
  box: BoxRect | null;
}

/**
 * Every way the view can change: navigation (`INIT`, `ZOOM`, `PAN`,
 * `BOX_ZOOM`, `RESET`, `SET_MODE`, `SET_BOX`) first, then pins, measurement,
 * layer and scale toggles, colour settings and legend visibility.
 */
export type PlotAction =
  /* ── Navigation ── */
  /** `logColor` / `logY`, when given, replace the current setting (new data's default). */
  | { type: "INIT"; extents: DataExtents; logColor?: boolean; logY?: boolean }
  /**
   * Re-fit the base domains without disturbing a zoomed view.
   * Dispatched when hiding a series changes the auto y-domain.
   */
  | { type: "SET_EXTENTS"; extents: DataExtents }
  | { type: "ZOOM"; factor: number; cx: number; cy: number; axes: ZoomAxes }
  | { type: "PAN"; dx: number; dy: number }
  | { type: "BOX_ZOOM"; rect: BoxRect }
  | { type: "RESET" }
  | { type: "SET_MODE"; mode: Mode }
  | { type: "SET_BOX"; box: BoxRect | null }
  /** Give both axes the smaller of their two zoom factors (equal aspect). */
  | { type: "LOCK_ASPECT" }
  /* ── Pins, measurement, layers, scales, colour and legend ── */
  | { type: "ADD_PIN"; x: number; y: number; label: string }
  | { type: "REMOVE_PIN"; id: number }
  | { type: "MEASURE_POINT"; x: number; y: number }
  | { type: "CLEAR" }
  | { type: "TOGGLE_CONTOURS" }
  /** Custom levels (cleaned, and contours switched on), or null for automatic. */
  | { type: "SET_CONTOUR_LEVELS"; levels: number[] | null }
  /** Labels on or off; switching them on also switches contours on. */
  | { type: "SET_CONTOUR_LABELS"; on: boolean }
  | { type: "TOGGLE_MARKERS" }
  | { type: "TOGGLE_LOG"; axis: "x" | "y" | "r" | "color" }
  | { type: "SET_COLOR"; colorscale?: string; colorRange?: [number, number] | null }
  | { type: "TOGGLE_SERIES"; index: number }
  /** Show only `index`; `count` is how many series the plot has. */
  | { type: "ISOLATE_SERIES"; index: number; count: number }
  | { type: "SHOW_ALL_SERIES" };

/* ── Hover readout ──────────────────────────────────────────────────────── */

/** One row of the readout: an optional colour swatch, a label and a value. */
export interface ReadoutRow {
  label: string;
  value: string;
  color?: string;
}

/** What the pointer is currently over, in both screen and data units. */
export interface HoverState {
  /** Pointer position in container pixels. */
  px: number;
  py: number;
  /** Cursor position in data units (cartesian) — null for polar. */
  x: number | null;
  y: number | null;
  rows: ReadoutRow[];
  /** Guide geometry for the overlay, in container pixels. */
  guide: HoverGuide | null;
  /** Axis badge texts (cartesian only). */
  xBadge?: string;
  yBadge?: string;
  /**
   * The hovered heatmap value, for the colour-bar marker. Null when
   * the cursor sits over a hole in the grid (inside the cable).
   */
  zValue?: number | null;
}

/** The overlay marks that go with a hover readout. */
export type HoverGuide =
  | { kind: "crosshair"; px: number; py: number }
  | { kind: "vline"; px: number; dots: { px: number; py: number; color: string }[] }
  | { kind: "spoke"; px: number; py: number; cx: number; cy: number };

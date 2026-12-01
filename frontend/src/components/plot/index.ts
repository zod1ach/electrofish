/**
 * Public surface of the plot renderer.
 *
 * `components/D3Plot.tsx` re-exports this file; that is the import path the
 * rest of the app uses for `D3Plot`, `PlotData`, `LineSeries` and `PolarSeries`.
 */

export { D3Plot } from "./Plot";
export type { D3PlotProps } from "./Plot";

export type {
  BoxRect,
  CircleShape,
  CoreShape,
  DataExtents,
  DataPoint,
  HoverGuide,
  HoverState,
  LineSeries,
  Measurement,
  Mode,
  Pin,
  PlotAction,
  PlotData,
  PlotShape,
  PolarMeshSpec,
  PolarSeries,
  ReadoutRow,
  ViewState,
  ZoomAxes,
  ZRef,
} from "./types";

export {
  MAX_PINS,
  MAX_ZOOM,
  MIN_ZOOM,
  ZOOM_STEP,
  isDefaultView,
  makeInitialView,
  viewReducer,
  zoomLevel,
} from "./view-reducer";

export { dataExtents, logFloors, nonPositiveCount } from "./scales";

export { SHORTCUTS } from "./interaction";
export {
  autoRangeData,
  autoRangeView,
  colorRamp,
  colorSettings,
  rampIndex,
  valueToT,
  type ColorSettings,
} from "./color";

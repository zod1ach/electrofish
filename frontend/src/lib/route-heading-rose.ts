/**
 * How a point of a route would fare with the cable on any heading.
 *
 * At one point the Earth's field is fixed; turning the cable changes how that
 * field lies in the cable's frame, and with it the disturbance. For bearings
 * all the way round, this evaluates the route profile's own quantities
 * (`lib/route-field.ts`) along a line across the cable: the largest change in
 * the field's direction at the seabed, and the largest compass deviation at
 * the sea surface or a sensor level. The cable's own field on each line does
 * not depend on the heading, so it is computed once per level.
 */

import { cableField, prepareFrame, quantityFrom, type Conductor, type RouteFrame, type RouteQuantity } from "@/lib/route-field";
import type { PlotData, PolarSeries } from "@/components/plot/types";

export interface RoseLevel {
  /** Series label, e.g. "Seabed: direction change". */
  label: string;
  /** Height of the line above the cable centre (m). */
  y: number;
  /** Half-width of the line across the cable (m). */
  halfWidth: number;
  quantity: RouteQuantity;
  color: string;
}

export interface RoseCurve {
  label: string;
  color: string;
  /** The largest size of the quantity across the line, per bearing; null where nothing could be evaluated. */
  values: (number | null)[];
  worst: { bearing: number; value: number } | null;
  best: { bearing: number; value: number } | null;
}

export interface HeadingRose {
  bearings: number[];
  curves: RoseCurve[];
}

/** Bearings from 0 up to (not including) 360 in `stepDeg` steps. */
export function roseBearings(stepDeg: number): number[] {
  const n = Math.max(4, Math.round(360 / stepDeg));
  return Array.from({ length: n }, (_, i) => (i * 360) / n);
}

export function headingRose(
  layout: Conductor[],
  currentA: number,
  frame: RouteFrame,
  levels: RoseLevel[],
  stepDeg = 5,
  samples = 121,
): HeadingRose {
  const bearings = roseBearings(stepDeg);
  const curves = levels.map((level): RoseCurve => {
    const fields: [number, number][] = [];
    for (let i = 0; i < samples; i++) {
      const x = -level.halfWidth + (2 * level.halfWidth * i) / (samples - 1);
      const f = cableField(layout, currentA, x, level.y);
      if (f) fields.push(f);
    }
    const values = bearings.map((bearingDeg) => {
      const value = quantityFrom(prepareFrame({ ...frame, bearingDeg }), level.quantity);
      let top = -Infinity;
      for (const [bx, by] of fields) {
        const v = Math.abs(value(bx, by));
        if (Number.isFinite(v) && v > top) top = v;
      }
      return Number.isFinite(top) ? top : null;
    });
    let worst: RoseCurve["worst"] = null;
    let best: RoseCurve["best"] = null;
    values.forEach((v, i) => {
      if (v === null) return;
      if (!worst || v > worst.value) worst = { bearing: bearings[i], value: v };
      if (!best || v < best.value) best = { bearing: bearings[i], value: v };
    });
    return { label: level.label, color: level.color, values, worst, best };
  });
  return { bearings, curves };
}

/** A bearing (0 = north, clockwise) as the polar plot's θ (0 = east, counter-clockwise). */
export function thetaOf(bearing: number): number {
  return (((90 - bearing) % 360) + 360) % 360;
}

/** The rose as a polar plot with compass labels, the route's own heading drawn as a spoke. */
export function rosePlot(rose: HeadingRose, routeHeading: number | null, headingColor: string): PlotData {
  const close = <T,>(values: T[]) => [...values, values[0]];
  const theta = close(rose.bearings.map(thetaOf));
  const series: PolarSeries[] = rose.curves.map((c) => ({ theta, r: close(c.values), label: c.label, color: c.color }));
  if (routeHeading !== null) {
    const top = Math.max(0, ...rose.curves.flatMap((c) => c.values.filter((v): v is number => v !== null)));
    if (top > 0) {
      const t = thetaOf(routeHeading);
      series.push({ theta: [t, t], r: [0, top], label: "Route heading", color: headingColor });
    }
  }
  return {
    type: "polar",
    title: "Effect against cable heading",
    subtitle: "Largest across the cable, for every bearing at this point",
    xlabel: "Bearing (°)",
    ylabel: "Angle (°)",
    rlabel: "Angle (°)",
    angle_axis: "bearing",
    polarSeries: series,
  };
}

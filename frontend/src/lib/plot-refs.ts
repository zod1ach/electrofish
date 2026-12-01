/**
 * Resolve `z_ref` references in a run's plots.
 *
 * A map that is only a rescaled copy of another — the DC anomaly in nT is the
 * cable's field in µT × 1000, and the "cable field equals the Earth field"
 * isoline is drawn on the same values — is sent as `{ plot, scale }` instead
 * of a second copy of a ~100k-node mesh. Every consumer (renderer, slices,
 * CSV, compare) reads `z`, so the reference is filled in once, here, when the
 * run is loaded. A reference to a missing plot leaves the map without data,
 * which the plot card shows as empty rather than failing the whole run.
 */

import type { PlotData, ZRef } from "@/components/D3Plot";

type Grid = (number | null)[][];

function scaled(source: Grid, scale: number): Grid {
  if (scale === 1) return source;
  return source.map((row) => row.map((v) => (typeof v === "number" && Number.isFinite(v) ? v * scale : null)));
}

function resolveRef(ref: ZRef | undefined, plots: Record<string, PlotData>): Grid | undefined {
  if (!ref || typeof ref.plot !== "string") return undefined;
  const source = plots[ref.plot]?.z;
  if (!Array.isArray(source)) return undefined;
  const scale = Number.isFinite(ref.scale) ? ref.scale : 1;
  return scaled(source, scale);
}

/** A copy of `plots` with every `z_ref` (map or isoline) turned into `z`. */
export function resolvePlotRefs<T extends Record<string, PlotData>>(plots: T): T {
  let changed = false;
  const out: Record<string, PlotData> = { ...plots };
  for (const [key, plot] of Object.entries(plots)) {
    if (!plot || typeof plot !== "object") continue;
    let next = plot;
    if (plot.z_ref && !Array.isArray(plot.z)) {
      const z = resolveRef(plot.z_ref, plots);
      if (z) next = { ...next, z };
    }
    if (plot.isolines?.some((iso) => iso.z_ref && !Array.isArray(iso.z))) {
      next = {
        ...next,
        isolines: plot.isolines.map((iso) =>
          iso.z_ref && !Array.isArray(iso.z) ? { ...iso, z: resolveRef(iso.z_ref, plots) } : iso,
        ),
      };
    }
    if (next !== plot) {
      out[key] = next;
      changed = true;
    }
  }
  return (changed ? out : plots) as T;
}

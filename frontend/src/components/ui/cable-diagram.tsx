import { useId, useMemo, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { useFormLayout } from "@/components/ui/form-shell";
import {
  DIAGRAM_H as H,
  DIAGRAM_W as W,
  MIN_R,
  SIGN_INSIDE_R,
  dcDiagram,
  frameDiagram,
  hvacDiagram,
  type CableDiagram,
  type DiagramConductor,
  type DiagramDimLine,
  type DiagramFrame,
  type DiagramLabel,
} from "@/lib/cable-diagram";

type Props = { kind: "hvac"; values: Record<string, string>; magnetic: boolean } | { kind: "dc"; values: Record<string, string> };

/**
 * A live cross-section of the cable on its form: drawn to scale from the
 * values typed (`lib/cable-diagram.ts`) in its surroundings (air, the sea
 * surface, water, the seabed and sediment), with a scale bar and the
 * dimensions in a list beside it.
 */
export function CableDiagramView(props: Props) {
  const { wide } = useFormLayout();
  const hatchId = `sediment-hatch-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const magnetic = props.kind === "hvac" ? props.magnetic : false;
  const { kind, values } = props;
  const diagram = useMemo(
    () => (kind === "hvac" ? hvacDiagram(values, magnetic) : dcDiagram(values)),
    [kind, values, magnetic],
  );
  const frame = useMemo(() => ("missing" in diagram ? null : frameDiagram(diagram, W, H)), [diagram]);

  if ("missing" in diagram || !frame) {
    return <p className="ui-help">{"missing" in diagram ? diagram.missing : null}</p>;
  }
  const enlarged = diagram.conductors.some((c) => c.r * frame.scale < MIN_R);
  const notes = [
    ...diagram.notes,
    ...(diagram.kind === "hvac"
      ? [
          "Cores are shown where they cross the plane half a lay length along, as on the maps, at the largest size that fits: their size is not a model input.",
        ]
      : []),
    ...(enlarged ? ["Some cables are drawn larger than to scale so they stay visible."] : []),
  ];

  return (
    <div className={cn("grid min-w-0 items-start gap-4", wide ? "grid-cols-[minmax(0,320px)_minmax(0,1fr)]" : "grid-cols-1")}>
      <div
        className="ui-well min-w-0 overflow-hidden"
        data-tip={
          diagram.kind === "hvac"
            ? "The cable's cross-section drawn to scale from the values in the form, in the water above the sediment, to check the geometry before a run"
            : "The cables drawn to scale from the values in the form, with the sign of each one's current, in the water above the sediment"
        }
      >
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="block h-auto w-full max-w-[320px]"
          role="img"
          aria-label={`Cross-section of the cable, to scale, with the seabed${diagram.surface !== null ? " and the sea surface" : ""}: ${diagram.dims.map((d) => `${d.label} ${d.value}`).join(", ")}`}
        >
          <Surroundings frame={frame} hatchId={hatchId} />
          {diagram.kind === "hvac" ? <HvacShapes d={diagram} f={frame} /> : <DcShapes d={diagram} f={frame} />}
          <Dimensions frame={frame} />
          <ScaleBar frame={frame} />
          {frame.labels.map((l) => (
            <FrameLabel key={l.id} label={l} />
          ))}
        </svg>
      </div>
      <div className="min-w-0 space-y-3">
        <dl className="grid min-w-0 gap-y-1">
          {diagram.dims.map((d) => (
            <div key={d.label} className="flex min-w-0 items-baseline justify-between gap-3">
              <dt className="min-w-0 truncate text-label text-ink-2" title={d.label}>
                {d.label}
              </dt>
              <dd className="ui-num shrink-0 text-label text-ink">{d.value}</dd>
            </div>
          ))}
        </dl>
        {diagram.kind === "dc" ? <PolarityKey /> : <HvacKey armour={!!diagram.armour} sheaths={diagram.sheaths.length > 0} />}
        <SurroundingsKey surface={diagram.surface !== null} />
        {notes.length > 0 && (
          <ul className="space-y-1">
            {notes.map((n) => (
              <li key={n} className="ui-help">
                {n}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const px = (f: DiagramFrame, x: number) => f.ox + x * f.scale;
const py = (f: DiagramFrame, y: number) => f.oy - y * f.scale;

function Label({ x, y, children, anchor = "middle", className }: { x: number; y: number; children: ReactNode; anchor?: "start" | "middle" | "end"; className?: string }) {
  return (
    <text x={x} y={y} textAnchor={anchor} dominantBaseline="middle" className={cn("text-meta fill-ink-2", className)}>
      {children}
    </text>
  );
}

const TONE_CLASS: Record<DiagramLabel["tone"], string> = {
  line: "fill-ink font-medium",
  layer: "fill-ink-2",
  dim: "ui-num fill-ink-2",
};

function FrameLabel({ label }: { label: DiagramLabel }) {
  return (
    <Label x={label.x} y={label.y} anchor={label.anchor} className={TONE_CLASS[label.tone]}>
      {label.text}
    </Label>
  );
}

/** Air (no fill), the sea surface, water, the seabed and the hatched sediment. */
function Surroundings({ frame, hatchId }: { frame: DiagramFrame; hatchId: string }) {
  const seabed = frame.seabed.py;
  return (
    <g>
      <defs>
        <pattern id={hatchId} width={8} height={8} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1={0} y1={0} x2={0} y2={8} className="stroke-sediment/35" strokeWidth={1} />
        </pattern>
      </defs>
      <rect x={0} y={frame.waterTop} width={W} height={Math.max(0, seabed - frame.waterTop)} className="fill-water/15" />
      <rect x={0} y={seabed} width={W} height={Math.max(0, H - seabed)} className="fill-sediment/15" />
      <rect x={0} y={seabed} width={W} height={Math.max(0, H - seabed)} fill={`url(#${hatchId})`} />
      {frame.surface && <line x1={0} y1={frame.surface.py} x2={W} y2={frame.surface.py} className="stroke-water" strokeWidth={1.5} />}
      <line x1={0} y1={seabed} x2={W} y2={seabed} className="stroke-sediment" strokeWidth={1.5} />
    </g>
  );
}

/** A dimension line with ticks at both ends, dashed with a break when not to scale. */
function DimLine({ dim }: { dim: DiagramDimLine }) {
  const { x0, y0, x1, y1 } = dim;
  const len = Math.hypot(x1 - x0, y1 - y0) || 1;
  const nx = (-(y1 - y0) / len) * 3;
  const ny = ((x1 - x0) / len) * 3;
  return (
    <g className="stroke-ink-3" strokeWidth={1}>
      <line x1={x0} y1={y0} x2={x1} y2={y1} strokeDasharray={dim.toScale ? undefined : "3 2"} />
      <line x1={x0 - nx} y1={y0 - ny} x2={x0 + nx} y2={y0 + ny} />
      <line x1={x1 - nx} y1={y1 - ny} x2={x1 + nx} y2={y1 + ny} />
      {dim.breakAt && (
        <path
          d={`M ${dim.breakAt.x - 5} ${dim.breakAt.y - 2} l 10 -4 M ${dim.breakAt.x - 5} ${dim.breakAt.y + 2} l 10 -4`}
          className="stroke-ink-2"
        />
      )}
    </g>
  );
}

function Dimensions({ frame }: { frame: DiagramFrame }) {
  return (
    <g>
      {frame.leader && (
        <line
          x1={frame.leader.x0}
          y1={frame.leader.y}
          x2={frame.leader.x1}
          y2={frame.leader.y}
          className="stroke-rule-strong"
          strokeWidth={1}
          strokeDasharray="2 2"
        />
      )}
      {frame.waterDim && <DimLine dim={frame.waterDim} />}
      {frame.burialDim && <DimLine dim={frame.burialDim} />}
      {frame.radiusDim && <DimLine dim={frame.radiusDim} />}
      {frame.spacingDims.map((d, i) => (
        <DimLine key={i} dim={d} />
      ))}
    </g>
  );
}

function ScaleBar({ frame }: { frame: DiagramFrame }) {
  const { px: len, x: x0, y } = frame.scaleBar;
  if (!(len > 0)) return null;
  return (
    <g className="stroke-ink-2" strokeWidth={1.25}>
      <line x1={x0} y1={y} x2={x0 + len} y2={y} />
      <line x1={x0} y1={y - 4} x2={x0} y2={y + 1} />
      <line x1={x0 + len} y1={y - 4} x2={x0 + len} y2={y + 1} />
    </g>
  );
}

function HvacShapes({ d, f }: { d: CableDiagram; f: DiagramFrame }) {
  const k = f.scale;
  const cx = px(f, 0);
  const cy = py(f, 0);
  const outline = d.outline!;
  const helix = d.helix!;
  const wireR = d.armour && d.armour.wires.length ? d.armour.wires[0].r * k : 0;
  return (
    <g>
      <circle cx={cx} cy={cy} r={outline.r * k} className="fill-raised stroke-ink-3" strokeWidth={1.25} />
      {d.armour && (
        <>
          <circle
            cx={cx}
            cy={cy}
            r={d.armour.mean * k}
            fill="none"
            className="stroke-caution/25"
            strokeWidth={Math.max(1, (d.armour.outer - d.armour.inner) * k)}
          />
          {wireR >= 0.6 &&
            d.armour.wires.map((w, i) => (
              <circle key={i} cx={px(f, w.cx)} cy={py(f, w.cy)} r={wireR} fill="none" className="stroke-caution/80" strokeWidth={0.75} />
            ))}
        </>
      )}
      <circle cx={cx} cy={cy} r={helix.r * k} fill="none" className="stroke-ink-3/70" strokeWidth={1} strokeDasharray="3 3" />
      {d.sheaths.map((s, i) => (
        <circle key={`s${i}`} cx={px(f, s.cx)} cy={py(f, s.cy)} r={s.r * k} fill="none" className="stroke-info/70" strokeWidth={1} strokeDasharray="4 2" />
      ))}
      {d.conductors.map((c) => (
        <g key={c.label}>
          <circle cx={px(f, c.cx)} cy={py(f, c.cy)} r={c.r * k} className="fill-panel stroke-ink-2" strokeWidth={1.25} />
          {c.r * k >= 8 && (
            <Label x={px(f, c.cx)} y={py(f, c.cy)} className="fill-ink">
              {c.label}
            </Label>
          )}
        </g>
      ))}
    </g>
  );
}

function conductorClass(c: DiagramConductor): string {
  return c.sign === -1 ? "fill-info/15 stroke-info" : "fill-caution/15 stroke-caution";
}

function DcShapes({ d, f }: { d: CableDiagram; f: DiagramFrame }) {
  const k = f.scale;
  return (
    <g>
      {d.conductors.map((c, i) => {
        const r = Math.max(c.r * k, MIN_R);
        const x = px(f, c.cx);
        const y = py(f, c.cy);
        const sign = c.sign === -1 ? "−" : "+";
        return (
          <g key={i}>
            {/* An opaque disc under the tint, so the sediment hatch does not show through. */}
            <circle cx={x} cy={y} r={r} className="fill-panel" />
            <circle cx={x} cy={y} r={r} className={conductorClass(c)} strokeWidth={1.25} />
            {r >= SIGN_INSIDE_R ? (
              <Label x={x} y={y} className="fill-ink text-label">
                {sign}
              </Label>
            ) : (
              <Label x={x} y={y - r - 7} className="fill-ink">
                {sign}
              </Label>
            )}
          </g>
        );
      })}
    </g>
  );
}

/** One entry of a drawing's key: a small swatch and its meaning. */
function KeyItem({ swatch, children }: { swatch: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <svg viewBox="0 0 16 12" className="h-3 w-4" aria-hidden="true">
        {swatch}
      </svg>
      {children}
    </span>
  );
}

function HvacKey({ armour, sheaths }: { armour: boolean; sheaths: boolean }) {
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-label text-ink-2"
      data-tip="Key to the drawing. The cores follow a helix, so the field pattern turns along the cable."
    >
      <KeyItem swatch={<circle cx="8" cy="6" r="5" className="fill-raised stroke-ink-2" strokeWidth={1.25} />}>Cores</KeyItem>
      <KeyItem swatch={<line x1="1" y1="6" x2="15" y2="6" className="stroke-ink-3" strokeWidth={1} strokeDasharray="3 2" />}>Helix</KeyItem>
      {sheaths && (
        <KeyItem swatch={<line x1="1" y1="6" x2="15" y2="6" className="stroke-info" strokeWidth={1} strokeDasharray="4 2" />}>Sheaths</KeyItem>
      )}
      {armour && (
        <KeyItem swatch={<circle cx="8" cy="6" r="3" fill="none" className="stroke-caution" strokeWidth={1} />}>Armour wires</KeyItem>
      )}
    </div>
  );
}

function PolarityKey() {
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-label text-ink-2"
      data-tip="Key to the drawing: which cables carry the current out (positive) and which carry it back (negative)"
    >
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <svg viewBox="0 0 12 12" className="h-3 w-3" aria-hidden="true">
          <circle cx="6" cy="6" r="5" className="fill-caution/15 stroke-caution" strokeWidth={1.25} />
        </svg>
        Current +I
      </span>
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <svg viewBox="0 0 12 12" className="h-3 w-3" aria-hidden="true">
          <circle cx="6" cy="6" r="5" className="fill-info/15 stroke-info" strokeWidth={1.25} />
        </svg>
        Current −I
      </span>
    </div>
  );
}

/** Key to the surroundings: the water, the sediment and the two interfaces. */
function SurroundingsKey({ surface }: { surface: boolean }) {
  return (
    <div className="space-y-1" data-tip="Key to the layers round the cable. Burial is geometry only: the sediment and the water are given no electrical or magnetic properties.">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-label text-ink-2">
        <KeyItem swatch={<rect x="1" y="1" width="14" height="10" className="fill-water/30 stroke-water" strokeWidth={1} />}>Water</KeyItem>
        <KeyItem swatch={<rect x="1" y="1" width="14" height="10" className="fill-sediment/30 stroke-sediment" strokeWidth={1} />}>Sediment</KeyItem>
      </div>
      <p className="ui-help">
        {surface
          ? "Sea surface: where air meets water. Seabed: where water meets sediment."
          : "Seabed: where water meets sediment."}
      </p>
    </div>
  );
}

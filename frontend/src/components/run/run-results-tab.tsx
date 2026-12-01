/**
 * Results tab.
 *
 * Single runs: the backend `results` dict as key/value tables — label on the
 * left, value on the right in mono, unit in `ink-3` — with the headline peak
 * lifted into its own readout.
 * Batch runs: a sortable table of every member run with its swept parameters,
 * peak values, status and error, plus a CSV export. The table scrolls sideways
 * inside its own container when it is wider than the panel.
 */

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Download } from "lucide-react";
import { phraseCase } from "@/lib/text-case";
import { EARTH_FIELD_NOT_INCLUDED, earthFieldLeftOut } from "@/lib/earth-field";
import { cn } from "@/lib/utils";
import { batchSweepParameters } from "@/lib/run-snapshot";
import { metricField, metricKeys, metricOptions, metricValue } from "@/lib/batch-metrics";
import {
  csvKeyIn,
  csvNumberIn,
  displayResult,
  displayUnit,
  formatDistanceToLevel,
  formatResult,
  formatValue,
  resultField,
  type DistanceToLevelRow,
} from "@/lib/units";
import { displayValue, unitTag, type UnitPrefs } from "@/lib/unit-prefs";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import {
  KvGrid,
  RunEmpty,
  RunPanel,
  sentenceCase,
  useNodeWidth,
  type KvItem,
} from "@/components/run/run-section";
import { StatusDot, type StatusTone } from "@/components/run/run-bar";
import type { AnalysisId, BatchSummary, Run, RunItem, RunItemStatus, SingleRunResults } from "@/types/runs";
import { useAdvanced } from "@/lib/project-mode";

/** Plain number formatting for the batch table's own cells. */
export function fmtVal(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "—";
    if (value !== 0 && (Math.abs(value) >= 1e5 || Math.abs(value) < 1e-3)) {
      return value.toExponential(3);
    }
    return Number(value.toPrecision(6)).toString();
  }
  return String(value);
}

/* ── Single run ──
 *
 * Every label, unit and precision comes from `lib/units.ts`: the Results
 * tab, the batch table and the CSV exports all read the same definitions, so a
 * key cannot be called one thing here and another thing there.
 *
 * Four keys are lifted out of the plain table because they are not single
 * numbers:
 *  - the headline peak, which gets its own readout and carries the phasor-norm
 *    caveat;
 *  - `b_norm_definition`, a sentence, rendered as the note under it;
 *  - `distance_to_level_uT`, a level → metres object, rendered as a table;
 *  - the polarisation trios, grouped so max/min/ellipticity read together.
 */

/** Keys that never belong in the plain table. */
const HANDLED_SEPARATELY = new Set([
  "b_norm_definition",
  "distance_to_level_uT",
  "points",
  "explorer",
  "km_summary",
  "location_summary",
  "summary_kind",
  /* Exposure: drawn by the distance, seabed and above-the-cable tables. */
  "worst_distance_to_level_uT",
  "worst_direction_to_level_uT",
  "worst_distance_to_level_uVm",
  "worst_direction_to_level_uVm",
  "worst_distance_to_level_nT",
  "worst_direction_to_level_nT",
  "worst_search_m",
  "seabed_exposure",
  "seabed_width_uT",
  "seabed_width_uVm",
  "seabed_width_nT",
  "seabed_angle_width_m",
  "water_column",
  /* Said once as a note when the background field was left out. */
  "earth_field_included",
]);

/** Candidates for the headline readout, in order of preference per analysis. */
const HEADLINE_KEYS = [
  "max_bfield_uT",
  "max_cable_uT",
  "max_bipole_uT",
  "max_anomaly_nT",
  "max_cable_field_uT",
  "f_max",
];

/**
 * Basic mode, for the cross-section analyses: the Summary keeps the peak and
 * least field and the Earth's field; the level, seabed and above-the-cable
 * tables stay; the specialist groups are advanced. Other analyses show
 * everything in both modes.
 */
const BASIC_LIMITED: ReadonlySet<AnalysisId> = new Set(["hvac-cross-section", "dc-cross-section"]);
const BASIC_SUMMARY_KEYS = new Set([
  "max_bfield_uT",
  "min_bfield_uT",
  "max_efield_Vm",
  "min_efield_Vm",
  "max_cable_uT",
  "min_cable_uT",
  "max_bipole_uT",
  "min_bipole_uT",
  "max_monopole_uT",
  "min_monopole_uT",
  "earth_field_nT",
]);

/** Polarisation ellipse groups. */
const POLARISATION_GROUPS: { title: string; keys: string[] }[] = [
  {
    title: "Magnetic polarisation",
    keys: ["max_b_instantaneous_uT", "min_b_instantaneous_uT", "ellipticity"],
  },
  {
    title: "Electric polarisation",
    keys: ["max_e_instantaneous_Vm", "min_e_instantaneous_Vm", "e_ellipticity"],
  },
];

/** Envelope over one lay length — reads as a set, like the trios. */
const ENVELOPE_KEYS = [
  "max_bfield_envelope_uT",
  "envelope_r_at_max_m",
  "envelope_z_at_max_m",
  "z_pos_m",
];

/** The heading rose's worst and best bearings (DC), read as a set. */
const ROSE_KEYS = [
  "rose_angle_worst_heading_deg",
  "rose_angle_worst_deg",
  "rose_angle_best_heading_deg",
  "rose_angle_best_deg",
  "rose_deviation_worst_heading_deg",
  "rose_deviation_worst_deg",
  "rose_deviation_best_heading_deg",
  "rose_deviation_best_deg",
];

/**
 * One result as a key/value row, with the unit split from the number so it can
 * be set in `ink-3`. Objects, lists and sentences fall back to `formatResult`.
 */
/** Hover help for the result labels a newcomer is least likely to know. */
const RESULT_TIPS: Record<string, string> = {
  sheath_reduction: "How much the cable's metal sheath reduces the field outside it. 1 means no reduction, smaller means more.",
  sheath_reduction_phase_deg: "The phase shift the sheath's induced currents add to the field outside the cable.",
  ellipticity: "Minor over major axis of the ellipse |B| traces over one cycle, where the field is largest. 0 is a line, 1 a circle.",
  e_ellipticity: "Minor over major axis of the ellipse |E| traces over one cycle, where the field is largest. 0 is a line, 1 a circle.",
  max_b_instantaneous_uT: "The largest |B| at any moment of the AC cycle, rather than the RMS-like phasor magnitude.",
  max_e_instantaneous_Vm: "The largest |E| at any moment of the AC cycle, rather than the RMS-like phasor magnitude.",
  harmonics: "How many terms of the series the field is summed over. The number is fixed by the model.",
  armour_thickness_m: "The armour wires' thickness as one solid layer, used by the armour reduction model.",
  r_max_m: "How far from the cable the search for each field level went before giving up.",
  worst_search_m: "How far the search for the worst-case reach of each level went.",
  envelope_r_at_max_m: "The distance from the cable axis where the largest |B| over a lay length is found.",
  envelope_z_at_max_m: "The position along the cable, within one lay length, where the largest |B| is found.",
  z_pos_m: "The position along the cable of the cross-section the maps show. The cores' helix turns with it.",
  field_declination_deg: "The angle between true north and magnetic north at the site, positive east.",
  field_inclination_deg: "How steeply the Earth's field dips below the horizontal at the site.",
  max_angle_deg: "The most the cable's field turns the direction of the Earth's field, which a compass or magnetometer would see.",
  max_scalar_anomaly_nT: "The largest change in total field strength the cable adds, what a magnetometer survey measures.",
  min_scalar_anomaly_nT: "The most negative change in total field strength the cable adds.",
  earth_field_nT: "The strength of the Earth's magnetic field at the site from the World Magnetic Model.",
};

function resultItem(key: string, value: unknown): KvItem {
  const field = resultField(key);
  const label = field.label;
  const tip = RESULT_TIPS[key];
  if (tip) return { ...resultValueItem(key, value, label), tip };
  return resultValueItem(key, value, label);
}

function resultValueItem(key: string, value: unknown, label: string): KvItem {
  const field = resultField(key);
  if (typeof value === "number") {
    if (field.kind === "count" && Number.isFinite(value)) {
      return { key, label, value: Math.round(value).toLocaleString() };
    }
    const shown = displayResult(key, value);
    return { key, label, value: shown.text, unit: shown.text === "—" ? undefined : shown.unit || undefined };
  }
  const { text } = formatResult(key, value);
  if (typeof value === "string") return { key, label, value: phraseCase(text), plain: true };
  return { key, label, value: text };
}

function groupItems(keys: string[], results: SingleRunResults): KvItem[] {
  return keys
    .filter((key) => results[key] !== undefined)
    .map((key) => resultItem(key, results[key]));
}

/**
 * "Distance to 1 µT: 2.31 m", with nulls spelled out rather than shown as —.
 *
 * `rMax` is the radial distance the backend's search actually reached
 * (`results.r_max_m`), so "not reached" can name a number. Stored runs without
 * that key pass `null`, and the copy falls back to naming the profile
 * instead of printing the literal string "r_max" at the reader.
 */
function DistanceToLevelPanel({
  rows,
  rMax,
}: {
  rows: DistanceToLevelRow[];
  rMax: string | null;
}) {
  const items: KvItem[] = rows.map((row) => {
    if (row.metres === null) {
      return {
        key: String(row.level),
        label: `Distance to ${row.label}`,
        value: rMax ? `Not reached within ${rMax}` : "Not reached in the profile",
        plain: true,
        tone: "muted",
      };
    }
    const value = formatValue(row.metres, "", 3);
    return { key: String(row.level), label: `Distance to ${row.label}`, value, unit: "m" };
  });
  return (
    <RunPanel title="Distance to reference level" bodyClassName="pb-3">
      <KvGrid items={items} maxColumns={1} />
      <p className="ui-help pt-2">
        Measured from the cable axis along the radial profile
        {rMax ? `, searched out to ${rMax}` : ""}.
      </p>
    </RunPanel>
  );
}

/* ── Exposure: reach, seabed and the line straight up ──
 *
 * The cross-sections report, per level, how far the field reaches in any
 * direction (over one lay length for an AC cable), how wide a stretch of
 * seabed is at or above it, and how high above the seabed it is still met.
 * Values are stored in µT, V/m and nT and shown in the viewer's units; the
 * |E| levels are µV/m and the angles degrees, which are not converted.
 */

type Muted = { text: string; title?: string; muted?: boolean };

interface WidthRow {
  level: number;
  width_m: number | null;
  left_m: number | null;
  right_m: number | null;
  state: "below" | "crossed" | "beyond";
}

interface SeabedGroup {
  key: string;
  unit: string;
  peak: number | null;
  peak_x_m: number | null;
  rows: WidthRow[];
}

interface SeabedExposure {
  seabed_y_m: number;
  surface_laid: boolean;
  half_width_m: number;
  basis: string;
  groups: SeabedGroup[];
}

interface HeightRow {
  level: number;
  height_m: number | null;
  state: "below" | "crossed" | "above";
}

interface ColumnGroup {
  key: string;
  unit: string;
  at_1m: number | null;
  at_surface: number | null;
  rows: HeightRow[];
}

interface WaterColumn {
  seabed_y_m: number;
  height_m: number;
  to_surface: boolean;
  basis: string;
  groups: ColumnGroup[];
}

function asGrouped<T extends { groups: unknown[] }>(value: unknown): T | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const groups = (value as { groups?: unknown }).groups;
  return Array.isArray(groups) ? (value as T) : null;
}

function asLevelMap(value: unknown): Record<string, number | null> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, number | null>)
    : null;
}

/** What each quantity is called in the tables, by the backend's group key. */
const QUANTITY_LABELS: Record<string, string> = {
  B: "|B|",
  E: "|E|",
  angle: "Field direction change",
  deviation: "Compass deviation, positive towards east",
  anomaly: "Scalar anomaly ΔF",
};

/** A value in its stored unit, shown in the viewer's: "1.234 mG". */
function shownValue(value: number | null | undefined, unit: string, prefs: UnitPrefs, precision = 4): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const shown = displayValue(value, unit, prefs);
  return formatValue(shown.value, shown.unit, precision);
}

/** Metres, read in kilometres from a kilometre up. */
function shownLength(metres: number | null | undefined, precision = 4): string {
  if (typeof metres !== "number" || !Number.isFinite(metres)) return "—";
  return Math.abs(metres) >= 1000
    ? formatValue(metres / 1000, "km", precision)
    : formatValue(metres, "m", precision);
}

/** What each level-table column holds. */
const LEVEL_HEAD_TIPS: Record<string, string> = {
  Level: "The field level the row is about, in your chosen units.",
  "Radial profile": "How far from the cable the level is met along the plotted radial line.",
  "Worst case": "The furthest the level reaches in any direction, the distance to plan for.",
  Direction: "The direction of the worst case, 0° to the right and 90° straight up.",
  Width: "The width of seabed where the field is at or above the level.",
  "From x": "Where that stretch of seabed starts, measured across from the cable.",
  "To x": "Where that stretch of seabed ends, measured across from the cable.",
};

/** A compact table of level rows: the level first, numbers right-aligned. */
function LevelTable({ head, rows }: { head: string[]; rows: { key: string; cells: Muted[] }[] }) {
  return (
    <div data-allow-hscroll className="min-w-0 overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="border-b border-rule">
            {head.map((label, i) => (
              <th
                key={label}
                scope="col"
                title={label}
                data-tip={LEVEL_HEAD_TIPS[label]}
                className={cn(
                  "h-8 whitespace-nowrap px-2 text-label font-medium text-ink-2 first:pl-0 last:pr-0",
                  i > 0 && "text-right",
                )}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="h-8 border-b border-rule last:border-0">
              {row.cells.map((cell, i) => (
                <td
                  key={i}
                  title={cell.title ?? cell.text}
                  className={cn(
                    "ui-num max-w-[12rem] truncate whitespace-nowrap px-2 text-body first:pl-0 last:pr-0",
                    i > 0 && "text-right",
                    cell.muted ? "text-ink-3" : i === 0 ? "text-ink-2" : "text-ink",
                  )}
                >
                  {cell.text}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A quantity's name on the left of a panel row, a short note on the right. */
function GroupHeading({ title, note }: { title: string; note?: string }) {
  return (
    <div className="flex h-8 min-w-0 items-end justify-between gap-4 pt-2">
      <h4 className="ui-label min-w-0 truncate" title={title}>
        {title}
      </h4>
      {note && (
        <span className="ui-num min-w-0 truncate text-label text-ink-3" title={note}>
          {note}
        </span>
      )}
    </div>
  );
}

/**
 * Distance to each level: along the radial profile (as before) and the worst
 * case, the furthest the level reaches in any direction, with that direction.
 * |E| (HVAC) and |ΔF| (DC) levels have a worst case only.
 */
function ReachPanel({
  results,
  rMax,
  prefs,
}: {
  results: SingleRunResults;
  rMax: string | null;
  prefs: UnitPrefs;
}) {
  const hvac = results.z_pos_m !== undefined;
  const search = shownLength(results.worst_search_m as number | undefined, 3);
  const blocks: { key: string; title: string; unit: string; profile?: Record<string, number | null> | null }[] = [
    { key: "uT", title: "|B|", unit: "µT", profile: asLevelMap(results.distance_to_level_uT) },
    { key: "uVm", title: "|E|", unit: "µV/m" },
    { key: "nT", title: "|ΔF|", unit: "nT" },
  ];
  const sections = blocks
    .map((block) => {
      const worst = asLevelMap(results[`worst_distance_to_level_${block.key}`]);
      const direction = asLevelMap(results[`worst_direction_to_level_${block.key}`]) ?? {};
      if (!worst) return null;
      const levels = Object.keys(worst)
        .map((k) => ({ k, level: Number(k) }))
        .filter((l) => Number.isFinite(l.level))
        .sort((a, b) => a.level - b.level);
      const rows = levels.map(({ k, level }) => {
        const profile = block.profile ? block.profile[k] : undefined;
        const reach = worst[k];
        const angle = direction[k];
        const cells: Muted[] = [{ text: shownValue(level, block.unit, prefs) }];
        if (block.profile) {
          cells.push(
            typeof profile === "number"
              ? { text: shownLength(profile, 4) }
              : { text: rMax ? `Beyond ${rMax}` : "Beyond the profile", muted: true },
          );
        }
        cells.push(
          typeof reach === "number"
            ? { text: shownLength(reach, 4) }
            : { text: `Beyond ${search}`, muted: true },
        );
        cells.push(typeof angle === "number" ? { text: formatValue(angle, "°", 4) } : { text: "—", muted: true });
        return { key: `${block.key}-${k}`, cells };
      });
      return { block, rows };
    })
    .filter((section): section is NonNullable<typeof section> => section !== null && section.rows.length > 0);

  if (sections.length === 0) return null;
  return (
    <RunPanel title="Distance to each level" bodyClassName="pb-3">
      {sections.map(({ block, rows }) => (
        <div key={block.key} className="min-w-0">
          {sections.length > 1 && <GroupHeading title={block.title} />}
          <LevelTable
            head={block.profile ? ["Level", "Radial profile", "Worst case", "Direction"] : ["Level", "Worst case", "Direction"]}
            rows={rows}
          />
        </div>
      ))}
      <p className="ui-help pt-2">
        {hvac
          ? "From the cable axis. The radial profile is the plotted line (φ = 0° at the map's plane). The worst case is any direction, anywhere along one lay length. Its direction is at the map's plane, 0° to the right and 90° straight up, and it turns with z, a full turn per lay length."
          : "From the cable centre. The radial profile is the line through the cable centres. The worst case is any direction, 0° to the right and 90° straight up."}
      </p>
    </RunPanel>
  );
}

/** Seabed width at or above each level, with the crossings and the peak. */
function SeabedPanel({ exposure, prefs }: { exposure: SeabedExposure; prefs: UnitPrefs }) {
  const where = exposure.surface_laid
    ? "Seabed at the cable's base"
    : `Seabed ${shownLength(exposure.seabed_y_m)} above the cable centre`;
  const reach = shownLength(exposure.half_width_m, 3);
  const groups = exposure.groups.filter((g) => Array.isArray(g.rows));
  return (
    <RunPanel title="Seabed above each level" meta={where} bodyClassName="pb-3">
      {groups.map((group) => {
        const peak =
          typeof group.peak === "number"
            ? `Peak ${shownValue(group.peak, group.unit, prefs)} at x = ${shownLength(group.peak_x_m)}`
            : undefined;
        const rows = group.rows.map((row) => {
          const level: Muted = { text: shownValue(row.level, group.unit, prefs) };
          if (row.state === "below") {
            return {
              key: `${group.key}-${row.level}`,
              cells: [level, { text: "Not reached", muted: true }, { text: "—", muted: true }, { text: "—", muted: true }],
            };
          }
          const side = (x: number | null, sign: string): Muted =>
            typeof x === "number" ? { text: shownLength(x) } : { text: `Beyond ${sign}${reach}`, muted: true };
          const width: Muted =
            typeof row.width_m === "number"
              ? { text: shownLength(row.width_m) }
              : { text: `Past ±${reach}`, title: `Still reached ${reach} from the cable`, muted: true };
          return { key: `${group.key}-${row.level}`, cells: [level, width, side(row.left_m, "−"), side(row.right_m, "")] };
        });
        return (
          <div key={group.key} className="min-w-0">
            <GroupHeading title={QUANTITY_LABELS[group.key] ?? group.key} note={peak} />
            {rows.length > 0 ? (
              <LevelTable head={["Level", "Width", "From x", "To x"]} rows={rows} />
            ) : (
              <p className="ui-help py-1">No levels asked for.</p>
            )}
          </div>
        );
      })}
      <p className="ui-help pt-2">
        {exposure.basis === "lay_length"
          ? "Across the cable at the seabed, the largest value each point sees over one lay length as the cores turn."
          : "Across the cable at the seabed, x to the right looking along the cable's heading."}
      </p>
    </RunPanel>
  );
}

/** The field straight up from the seabed over the cable. */
function WaterColumnPanel({ column, prefs }: { column: WaterColumn; prefs: UnitPrefs }) {
  const top = shownLength(column.height_m);
  const meta = column.to_surface ? `Sea surface ${top} above the seabed` : `Up to ${top} above the seabed`;
  const topLabel = column.to_surface ? "The sea surface" : "Past the top";
  return (
    <RunPanel title="Field above the cable" meta={meta} bodyClassName="pb-3">
      {column.groups.map((group) => {
        const items: KvItem[] = [
          {
            key: "at_1m",
            label: "At 1 m above the seabed",
            value: shownValue(group.at_1m, group.unit, prefs),
          },
        ];
        if (column.to_surface) {
          items.push({ key: "at_surface", label: "At the sea surface", value: shownValue(group.at_surface, group.unit, prefs) });
        }
        for (const row of group.rows) {
          const label = `Reaches ${shownValue(row.level, group.unit, prefs)} up to`;
          items.push(
            row.state === "crossed"
              ? { key: `l-${row.level}`, label, value: shownLength(row.height_m) }
              : {
                  key: `l-${row.level}`,
                  label,
                  value: row.state === "below" ? "Not above the seabed" : topLabel,
                  plain: true,
                  tone: "muted",
                },
          );
        }
        return (
          <div key={group.key} className="min-w-0">
            <GroupHeading title={QUANTITY_LABELS[group.key] ?? group.key} />
            <KvGrid items={items} maxColumns={1} />
          </div>
        );
      })}
      <p className="ui-help pt-2">
        {column.basis === "lay_length"
          ? "Straight up from the seabed over the cable, the largest value over one lay length."
          : column.groups.some((g) => g.key === "anomaly")
            ? "Straight up from the seabed over the cable centre. ΔF levels are met where |ΔF| reaches them."
            : "Straight up from the seabed over the cable centre."}
      </p>
    </RunPanel>
  );
}

/**
 * The note under the headline number. The backend's definition is written for
 * a script ("phasor RMS-like norm sqrt(|Br|^2+…); see max_b_instantaneous_uT"),
 * so the one it sends today is said in words; anything else is shown as sent.
 */
function definitionText(raw: string): string {
  if (raw.includes("sqrt(|Br|^2+|Bphi|^2+|Bz|^2)")) {
    return (
      "The phasor norm √(|Br|² + |Bφ|² + |Bz|²), an RMS-like magnitude. The true peak over a cycle is " +
      `reported as ${resultField("max_b_instantaneous_uT").label}.`
    );
  }
  return phraseCase(raw);
}

function HeadlineTile({
  headlineKey,
  value,
  definition,
}: {
  headlineKey: string;
  value: unknown;
  definition: string | null;
}) {
  const field = resultField(headlineKey);
  const { text, unit } = displayResult(headlineKey, value);
  return (
    <section className="ui-card flex min-w-0 flex-col gap-2 p-4">
      <h3
        className="ui-label"
        title={field.label}
        data-tip="The run's headline number: the largest field found by this analysis."
      >
        {field.label}
      </h3>
      <p className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
        <span className="ui-num truncate text-readout text-ink" title={`${text} ${unit}`}>
          {text}
        </span>
        {unit && text !== "—" && <span className="ui-num text-title font-normal text-ink-3">{unit}</span>}
      </p>
      {definition && <p className="ui-help max-w-[60ch]">{definitionText(definition)}</p>}
    </section>
  );
}

function SingleResults({ results, basicOnly }: { results: SingleRunResults; basicOnly: boolean }) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const width = useNodeWidth(node);
  const entries = Object.entries(results ?? {});

  const definition =
    typeof results?.b_norm_definition === "string" && results.b_norm_definition.trim()
      ? results.b_norm_definition.trim()
      : null;

  const headlineKey = HEADLINE_KEYS.find((key) => results?.[key] !== undefined) ?? null;

  const levelRows = useMemo(
    () => formatDistanceToLevel(results?.distance_to_level_uT, 3),
    [results],
  );
  const prefs = useUnitPrefs();

  if (entries.length === 0) {
    return <RunEmpty>This run stored no headline numbers.</RunEmpty>;
  }

  const grouped = new Set<string>([
    ...(headlineKey ? [headlineKey] : []),
    ...POLARISATION_GROUPS.flatMap((g) => g.keys),
    ...ENVELOPE_KEYS,
    ...ROSE_KEYS,
  ]);

  /* Runs made before the exposure tables carry none of these. */
  const hasReach = ["uT", "uVm", "nT"].some((k) => asLevelMap(results[`worst_distance_to_level_${k}`]) !== null);
  const seabed = asGrouped<SeabedExposure>(results.seabed_exposure);
  const column = asGrouped<WaterColumn>(results.water_column);
  const exposureColumns = width >= 900 && seabed && column ? 2 : 1;

  const allRest = entries.filter(([key]) => !HANDLED_SEPARATELY.has(key) && !grouped.has(key));
  const rest = allRest
    .filter(([key]) => !basicOnly || BASIC_SUMMARY_KEYS.has(key))
    .map(([key, value]) => resultItem(key, value));

  // The resolved radial search limit. `formatValue` returns "—" when the key is
  // absent (an older stored run without r_max_m); normalise that to null so the
  // table can choose different wording rather than print a dash mid-sentence.
  const rMaxText = formatValue(results?.r_max_m ?? results?.r_max, "m", 3);
  const rMax = rMaxText === "—" ? null : rMaxText;

  // `basic`: shown in basic mode. The specialist groups are advanced only.
  const allGroups = [
    ...POLARISATION_GROUPS.map((g) => ({ title: g.title, items: groupItems(g.keys, results), basic: false })),
    { title: "Axial plane and envelope", items: groupItems(ENVELOPE_KEYS, results), basic: false },
    { title: "Effect against cable heading", items: groupItems(ROSE_KEYS, results), basic: false },
  ].filter((g) => g.items.length > 0);
  const groups = allGroups.filter((g) => !basicOnly || g.basic);
  const moreInAdvanced = basicOnly && (rest.length < allRest.length || groups.length < allGroups.length);

  const sideBySide = width >= 900;
  const panelColumns = width >= 1180 ? 3 : width >= 760 ? 2 : 1;

  return (
    <div ref={setNode} className="min-w-0 space-y-4">
      {earthFieldLeftOut(results) && (
        <p className="ui-help max-w-[70ch]" data-tip="Set by the switch Include background geomagnetic field in the cable file">
          {EARTH_FIELD_NOT_INCLUDED}
        </p>
      )}
      <div
        className={cn(
          "grid min-w-0 items-start gap-4",
          sideBySide && headlineKey && rest.length > 0
            ? "grid-cols-[minmax(16rem,22rem)_minmax(0,1fr)]"
            : "grid-cols-1",
        )}
      >
        {headlineKey && (
          <HeadlineTile
            headlineKey={headlineKey}
            value={results[headlineKey]}
            definition={definition}
          />
        )}
        {rest.length > 0 && (
          <RunPanel title="Summary" bodyClassName="pb-2">
            <KvGrid items={rest} maxColumns={sideBySide ? 2 : 3} />
          </RunPanel>
        )}
      </div>

      {(levelRows.length > 0 || hasReach || groups.length > 0) && (
        <div
          className="grid min-w-0 items-start gap-4"
          style={{ gridTemplateColumns: `repeat(${panelColumns}, minmax(0, 1fr))` }}
        >
          {hasReach ? (
            <ReachPanel results={results} rMax={rMax} prefs={prefs} />
          ) : (
            levelRows.length > 0 && <DistanceToLevelPanel rows={levelRows} rMax={rMax} />
          )}
          {groups.map((group) => (
            <RunPanel key={group.title} title={group.title} bodyClassName="pb-2">
              <KvGrid items={group.items} maxColumns={1} />
            </RunPanel>
          ))}
        </div>
      )}

      {(seabed || column) && (
        <div
          className="grid min-w-0 items-start gap-4"
          style={{ gridTemplateColumns: `repeat(${exposureColumns}, minmax(0, 1fr))` }}
        >
          {seabed && <SeabedPanel exposure={seabed} prefs={prefs} />}
          {column && <WaterColumnPanel column={column} prefs={prefs} />}
        </div>
      )}

      {definition && !headlineKey && <p className="ui-help max-w-[70ch]">{definitionText(definition)}</p>}
      {moreInAdvanced && <p className="ui-help">More results are in Advanced.</p>}
    </div>
  );
}

/* ── Batch table ── */

type SortDir = "asc" | "desc";

const ITEM_STATUS: Record<RunItemStatus, { label: string; tone: StatusTone }> = {
  pending: { label: "Pending", tone: "idle" },
  running: { label: "Running", tone: "busy" },
  done: { label: "Done", tone: "good" },
  error: { label: "Failed", tone: "alert" },
  cancelled: { label: "Cancelled", tone: "muted" },
};

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function BatchResults({
  run,
  items,
  summary,
}: {
  run: Run;
  items: RunItem[];
  summary: BatchSummary | null;
}) {
  const [sortKey, setSortKey] = useState("run_number");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  /* Peaks are stored in µT and V/m; the table and its CSV show the viewer's units. */
  const units = useUnitPrefs();
  const bUnit = displayValue(0, "µT", units).unit;
  const eUnit = displayValue(0, "V/m", units).unit;
  const shownB = (v: number | null | undefined) => (typeof v === "number" ? displayValue(v, "µT", units).value : v);
  const shownE = (v: number | null | undefined) => (typeof v === "number" ? displayValue(v, "V/m", units).value : v);

  const sweptKeys = useMemo(() => {
    const fromSummary = summary?.swept_keys ?? [];
    if (fromSummary.length > 0) return fromSummary;
    const keys = new Set<string>();
    for (const item of items) for (const key of Object.keys(item.params ?? {})) keys.add(key);
    return [...keys];
  }, [summary, items]);

  const labels = useMemo(() => {
    const out: Record<string, { label: string; unit: string }> = {};
    for (const p of batchSweepParameters(run.input_snapshot)) {
      out[p.key] = { label: p.label || p.key, unit: p.unit ?? "" };
    }
    return out;
  }, [run.input_snapshot]);

  /* Every result the items recorded (`metrics`; empty on older runs): the
   * table shows the ones that change across the batch — the peaks have their
   * own columns — and the CSV carries all of them; both in the viewer's units. */
  const csvMetricKeys = useMemo(() => metricKeys(items), [items]);
  const tableMetricKeys = useMemo(
    () => metricOptions(items).map((o) => o.key).filter((k) => k !== "peak_b" && k !== "peak_e"),
    [items],
  );

  const sorted = useMemo(() => {
    const rows = [...items];
    const get = (item: RunItem): number | string => {
      if (sortKey === "run_number") return item.run_number ?? 0;
      if (sortKey === "peak_b") return item.peak_b ?? Number.NEGATIVE_INFINITY;
      if (sortKey === "peak_e") return item.peak_e ?? Number.NEGATIVE_INFINITY;
      if (sortKey.startsWith("metric:")) {
        return metricValue(item, sortKey.slice("metric:".length)) ?? Number.NEGATIVE_INFINITY;
      }
      if (sortKey === "status") return item.status;
      const raw = item.params?.[sortKey];
      const n = Number(raw);
      return Number.isFinite(n) ? n : String(raw ?? "");
    };
    rows.sort((a, b) => {
      const av = get(a);
      const bv = get(b);
      const cmp =
        typeof av === "number" && typeof bv === "number"
          ? av - bv
          : String(av).localeCompare(String(bv));
      return sortDir === "asc" ? cmp : -cmp;
    });
    return rows;
  }, [items, sortKey, sortDir]);

  const toggleSort = (key: string) => {
    if (key === sortKey) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const exportCsv = () => {
    const header = [
      "run_number",
      ...sweptKeys,
      `peak_b_${unitTag(bUnit)}`,
      `peak_e_${unitTag(eUnit)}`,
      ...csvMetricKeys.map((k) => csvKeyIn(k, metricField(k).unit, units)),
      "status",
      "duration_ms",
      "error",
    ];
    const lines = [header.join(",")];
    for (const item of sorted) {
      lines.push(
        [
          item.run_number ?? "",
          ...sweptKeys.map((k) => item.params?.[k] ?? ""),
          shownB(item.peak_b) ?? "",
          shownE(item.peak_e) ?? "",
          ...csvMetricKeys.map((k) => csvNumberIn(metricValue(item, k), metricField(k).unit, units) ?? ""),
          item.status,
          item.duration_ms ?? "",
          item.error_message ?? "",
        ]
          .map(csvCell)
          .join(","),
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href;
    link.download = `${run.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  };

  const columns: { key: string; label: string; unit: string; numeric: boolean }[] = [
    { key: "run_number", label: "Run", unit: "", numeric: true },
    ...sweptKeys.map((k) => ({
      key: k,
      label: sentenceCase(labels[k]?.label ?? k),
      unit: labels[k]?.unit ?? "",
      numeric: true,
    })),
    { key: "peak_b", label: "Peak |B|", unit: bUnit, numeric: true },
    { key: "peak_e", label: "Peak |E|", unit: eUnit, numeric: true },
    ...tableMetricKeys.map((k) => ({
      key: `metric:${k}`,
      label: metricField(k).label,
      unit: displayUnit(metricField(k).unit, units),
      numeric: true,
    })),
    { key: "status", label: "Status", unit: "", numeric: false },
  ];

  if (items.length === 0) {
    return <RunEmpty>No per-run rows yet.</RunEmpty>;
  }

  const failed = items.filter((i) => i.status === "error").length;

  return (
    <RunPanel
      title="Runs"
      meta={`Runs: ${items.length}${failed ? `; Failed: ${failed}` : ""}`}
      actions={
        <button
          type="button"
          onClick={exportCsv}
          className="ui-btn ui-btn-ghost ui-btn-sm"
          data-tip="Save this table of batch runs, with their swept parameters and results, as a CSV file."
        >
          <Download className="h-3.5 w-3.5" />
          Export CSV
        </button>
      }
      bodyClassName="px-0 py-0"
    >
      <div data-allow-hscroll className="min-w-0 overflow-x-auto">
        <table className="w-full min-w-max border-collapse text-left">
          <thead>
            <tr className="border-b border-rule">
              {columns.map((col) => {
                const active = sortKey === col.key;
                const full = col.unit ? `${col.label} (${col.unit})` : col.label;
                const SortIcon = active ? (sortDir === "asc" ? ArrowUp : ArrowDown) : ArrowUpDown;
                return (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                    className={cn("h-9 px-3 first:pl-4 font-normal", col.numeric && "text-right")}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(col.key)}
                      title={full}
                      data-tip="Sort the runs by this column. Click again to reverse the order."
                      className={cn(
                        "inline-flex max-w-[14rem] items-center gap-1 whitespace-nowrap text-label font-medium",
                        active ? "text-ink" : "text-ink-2 hover:text-ink",
                        col.numeric && "flex-row-reverse",
                      )}
                    >
                      <span className="min-w-0 truncate">
                        {col.label}
                        {col.unit && <span className="ml-1 font-normal text-ink-3">{col.unit}</span>}
                      </span>
                      <SortIcon
                        className={cn("h-3 w-3 shrink-0", active ? "text-ink-2" : "text-ink-3")}
                      />
                    </button>
                  </th>
                );
              })}
              {/* Takes the slack, so the number columns stay snug on a wide panel. */}
              <th
                scope="col"
                className="h-9 w-full px-3 pr-4 text-label font-medium text-ink-2"
                data-tip="Why a run failed, when it did."
              >
                Error
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((item) => {
              const status = ITEM_STATUS[item.status] ?? ITEM_STATUS.pending;
              return (
                <tr key={item.id} className="h-8 border-b border-rule last:border-0 hover:bg-raised/60">
                  <td className="ui-num px-3 pl-4 text-right text-body text-ink-2">
                    {item.run_number ?? "—"}
                  </td>
                  {sweptKeys.map((k) => (
                    <td key={k} className="ui-num px-3 text-right text-body text-ink">
                      {item.params?.[k] !== undefined && item.params?.[k] !== null
                        ? fmtVal(Number(item.params[k]) || item.params[k])
                        : "—"}
                    </td>
                  ))}
                  <td className="ui-num px-3 text-right text-body text-ink">{fmtVal(shownB(item.peak_b))}</td>
                  <td className="ui-num px-3 text-right text-body text-ink">{fmtVal(shownE(item.peak_e))}</td>
                  {tableMetricKeys.map((k) => (
                    <td key={k} className="ui-num px-3 text-right text-body text-ink">
                      {fmtVal(csvNumberIn(metricValue(item, k), metricField(k).unit, units))}
                    </td>
                  ))}
                  <td className="px-3">
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-body text-ink-2">
                      <StatusDot tone={status.tone} />
                      {status.label}
                    </span>
                  </td>
                  <td className="px-3 pr-4">
                    {item.error_message ? (
                      <span
                        className="block max-w-[24rem] truncate text-label text-alert"
                        title={item.error_message}
                      >
                        {item.error_message}
                      </span>
                    ) : (
                      <span className="text-ink-3">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </RunPanel>
  );
}

/* ── Tab ── */

export interface RunResultsTabProps {
  run: Run | null;
  items: RunItem[];
}

export function RunResultsTab({ run, items }: RunResultsTabProps) {
  // Values are shown in the viewer's units: redraw when they change.
  useUnitPrefs();
  const advanced = useAdvanced();
  if (!run) return null;
  if (run.input_kind === "batch") {
    return (
      <BatchResults run={run} items={items} summary={(run.results as BatchSummary) ?? null} />
    );
  }
  return (
    <SingleResults
      results={(run.results as SingleRunResults) ?? {}}
      basicOnly={!advanced && BASIC_LIMITED.has(run.analysis)}
    />
  );
}

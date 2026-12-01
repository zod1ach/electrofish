/**
 * The contour controls shared by a plot's colour panel and the figure editor:
 * Automatic or Custom levels, the levels typed as text, and a switch that
 * writes each level's value on its line.
 *
 * Typed levels are applied on Enter, when the field loses focus, or straight
 * away when a choice fills the field for you. They are in the units the
 * colour bar shows.
 */

import { useId, useState } from "react";
import { Switch } from "@/components/ui/form-shell";
import {
  formatContourLevels,
  levelsInside,
  parseContourLevels,
  sameContourLevels,
} from "./contour-levels";

export interface ContourLevelsFieldProps {
  /** Applied custom levels; null = automatic. */
  levels: number[] | null;
  labels: boolean;
  /** The colour bar's unit, shown with the field. */
  unit?: string;
  /** The levels drawn automatically, to start custom ones from. */
  automatic: number[] | null;
  /** The values the map holds, to say how many levels can draw a line. */
  range: [number, number] | null;
  onLevels: (levels: number[] | null) => void;
  onLabels: (on: boolean) => void;
  /** Called when Custom is chosen with nothing to apply yet: contours should show. */
  onEnable?: () => void;
  /** The heading over the controls. */
  title?: string;
}

export function ContourLevelsField({
  levels,
  labels,
  unit,
  automatic,
  range,
  onLevels,
  onLabels,
  onEnable,
  title = "Contours",
}: ContourLevelsFieldProps) {
  const inputId = useId();
  const [custom, setCustom] = useState(levels !== null);
  const [text, setText] = useState(() => (levels ? formatContourLevels(levels) : ""));
  const [attempted, setAttempted] = useState(false);

  /* Levels changed from outside (a unit change, a reset): show them. */
  const [seen, setSeen] = useState(levels);
  if (seen !== levels) {
    setSeen(levels);
    if (levels !== null) {
      setCustom(true);
      if (!sameContourLevels(parseContourLevels(text).levels, levels)) setText(formatContourLevels(levels));
    }
  }

  const parsed = parseContourLevels(text);
  const showProblem = parsed.problem !== null && (attempted || text.trim() !== "");

  const apply = () => {
    setAttempted(true);
    if (parsed.problem !== null) return;
    if (!sameContourLevels(parsed.levels, levels)) onLevels(parsed.levels);
  };

  const fillFrom = (from: number[]) => {
    setText(formatContourLevels(from));
    setAttempted(false);
    onLevels(from);
  };

  const chooseCustom = () => {
    setCustom(true);
    if (levels !== null) return;
    const draft = parseContourLevels(text);
    if (draft.problem === null) onLevels(draft.levels);
    else if (automatic?.length) fillFrom(automatic);
    else onEnable?.();
  };

  const chooseAutomatic = () => {
    setCustom(false);
    setAttempted(false);
    if (levels !== null) onLevels(null);
  };

  const shown = parsed.problem === null ? parsed.levels : (levels ?? []);
  const inside = range && shown.length ? levelsInside(shown, range[0], range[1]) : null;

  return (
    <div className="space-y-2">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="ui-label" title={title}>
          {title}
        </span>
        <div role="group" aria-label="Contour levels" className="ui-segmented">
          <button
            type="button"
            aria-pressed={!custom}
            className="ui-segment h-6"
            data-tip="Draw contours at levels picked to suit the colour scale."
            onClick={chooseAutomatic}
          >
            Automatic
          </button>
          <button
            type="button"
            aria-pressed={custom}
            className="ui-segment h-6"
            data-tip="Draw contours only at levels you type."
            onClick={chooseCustom}
          >
            Custom
          </button>
        </div>
      </div>

      {custom && (
        <div className="space-y-1.5">
          <label className="ui-field" htmlFor={inputId}>
            <span className="ui-label">{unit ? `Levels (${unit})` : "Levels"}</span>
            <input
              id={inputId}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                apply();
              }}
              onBlur={() => text.trim() !== "" && apply()}
              placeholder="1, 10, 100"
              spellCheck={false}
              aria-invalid={showProblem || undefined}
              data-tip="The values to draw contours at, in the colour bar's units. Separate them with commas, or type a range as start:step:stop, such as 0:5:50."
              data-tip-keys="Enter"
              className="ui-input h-7 font-mono text-label"
            />
          </label>
          <p className="ui-help">Separate levels with commas, or type a range as start:step:stop.</p>
          {showProblem && <p className="ui-help text-alert">{parsed.problem}</p>}
          {!showProblem && inside !== null && inside < shown.length && (
            <p className="ui-help">
              Levels inside the data range: {inside} of {shown.length}
            </p>
          )}
          {!!automatic?.length && (
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-ghost -ml-2 px-2"
              data-tip="Fill the field with the levels the automatic choice draws, to edit from there."
              onClick={() => fillFrom(automatic)}
            >
              Use the automatic levels as a start
            </button>
          )}
        </div>
      )}

      <Switch
        label="Label the levels"
        tip="Write each contour's value on its line, where there is room."
        checked={labels}
        onChange={onLabels}
      />
    </div>
  );
}

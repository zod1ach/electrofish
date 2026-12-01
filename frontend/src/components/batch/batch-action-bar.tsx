/**
 * Batch Explorer actions: the selection controls (count, select all
 * filtered, clear) that sit above the results, and the primary
 * "Run selected (N)" that opens the Run Builder on the current selection.
 *
 * "Run selected" lives in the explorer header, like Save on the model forms,
 * rather than in a bar pinned to the bottom of the screen: a pinned bar sits
 * on top of whatever scrolls under it (the filter column of a location batch
 * is taller than the screen), and nothing may cover content.
 */

import { CheckCheck, Play, X } from "lucide-react";

export function BatchRunSelectedButton({
  selectedCount,
  onRunSelected,
}: {
  selectedCount: number;
  onRunSelected: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onRunSelected}
      disabled={selectedCount === 0}
      className="ui-btn ui-btn-primary"
      data-tip={
        selectedCount === 0
          ? "Select runs in the table or grid first, then open them in the run builder."
          : `Opens the run builder with the ${selectedCount} selected run${selectedCount === 1 ? "" : "s"} as its input, ready to choose an analysis.`
      }
    >
      <Play className="h-4 w-4" aria-hidden="true" />
      Run selected
      <span className="ui-num">({selectedCount})</span>
    </button>
  );
}

export function BatchSelectionControls({
  selectedCount,
  filteredCount,
  onSelectAll,
  onClearSelection,
}: {
  selectedCount: number;
  /** Runs left after the filters; "Select all" selects these. */
  filteredCount: number;
  onSelectAll: () => void;
  onClearSelection: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <button
        type="button"
        onClick={onSelectAll}
        disabled={filteredCount === 0}
        className="ui-btn ui-btn-sm ui-btn-ghost"
        data-tip={`Selects the ${filteredCount} runs that match the filters, on every page.`}
      >
        <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
        Select all
      </button>
      {selectedCount > 0 && (
        <button
          type="button"
          onClick={onClearSelection}
          className="ui-btn ui-btn-sm ui-btn-ghost"
          title="Clear the selection"
          data-tip="Deselects every run. The filters stay as they are."
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          Clear
        </button>
      )}
    </div>
  );
}

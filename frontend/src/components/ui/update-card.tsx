import { useEffect } from "react";
import { ArrowDownToLine, ChevronDown, Download, RefreshCw, RotateCcw, X } from "lucide-react";
import { useCornerHeight } from "@/lib/corner-stack";
import {
  cancelDownload,
  cardVisible,
  checkForUpdates,
  downloadUpdate,
  etaText,
  formatBytes,
  formatReleaseDate,
  formatSpeed,
  hideCard,
  installUpdate,
  setCollapsed,
  skipVersion,
  startUpdates,
  useUpdates,
  type UpdateState,
} from "@/lib/updates";
import { ReleaseNotes } from "@/components/ui/release-notes";

const GAP = 16;
const STACK_GAP = 12;

/**
 * The update card in the bottom-right corner of the desktop app: a newer
 * version with its notes (Update now, Later, Skip this version), the download
 * with its progress, then Restart and install. It folds to a small chip, and
 * sits above the welcome card when both show. In a browser it renders nothing.
 */
export function UpdateCard() {
  useEffect(() => startUpdates(), []);
  const view = useUpdates();
  const welcomeHeight = useCornerHeight("welcome");
  const state = view.state;
  if (!state || !cardVisible(view)) return null;

  const bottom = GAP + (welcomeHeight ? welcomeHeight + STACK_GAP : 0);

  if (view.collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        className="ui-btn ui-btn-secondary fixed right-4 z-[60] shadow-pop"
        style={{ bottom }}
        data-tip="Open the update card again"
      >
        <ArrowDownToLine className="h-4 w-4 text-signal" aria-hidden="true" />
        {chipLabel(state)}
      </button>
    );
  }

  return (
    <aside
      aria-labelledby="update-card-title"
      className="ui-card fixed right-4 z-[60] flex max-h-[min(560px,calc(100vh-6rem))] w-[380px] max-w-[calc(100vw-2rem)] flex-col p-4 shadow-xl shadow-black/50"
      style={{ bottom }}
    >
      <div className="flex items-start gap-2">
        <h2 id="update-card-title" className="ui-truncate min-w-0 flex-1 text-heading font-medium text-ink" title={title(state)}>
          {title(state)}
        </h2>
        <button
          type="button"
          className="ui-icon-btn -mr-1 -mt-1 h-7 w-7"
          aria-label="Minimise"
          data-tip="Fold this card into a small button in the corner. Nothing is stopped."
          onClick={() => setCollapsed(true)}
        >
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      <Body state={state} installing={view.installing} />
    </aside>
  );
}

function title(state: UpdateState): string {
  switch (state.status) {
    case "downloading":
      return `Downloading version ${state.version ?? ""}`.trim();
    case "downloaded":
      return `Ready to install version ${state.version ?? ""}`.trim();
    case "error":
      return "The update did not download";
    default:
      return `Update available: version ${state.version ?? ""}`.trim();
  }
}

function chipLabel(state: UpdateState): string {
  if (state.status === "downloading") return `Downloading: ${Math.floor(state.percent ?? 0)}%`;
  if (state.status === "downloaded") return "Update ready";
  return "Update available";
}

function Body({ state, installing }: { state: UpdateState; installing: boolean }) {
  const released = formatReleaseDate(state.date);
  const facts = [
    `You have version ${state.currentVersion}.`,
    released ? `Released on ${released}.` : null,
    state.size ? `Download size: ${formatBytes(state.size)}.` : null,
  ]
    .filter(Boolean)
    .join(" ");

  if (state.status === "downloading") {
    const total = state.total || state.size || 0;
    const done = state.transferred ?? 0;
    const percent = Math.max(0, Math.min(100, state.percent ?? (total ? (done / total) * 100 : 0)));
    return (
      <div className="mt-2 flex flex-col gap-2">
        <div
          role="progressbar"
          aria-label="Download progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(percent)}
          className="h-1.5 w-full overflow-hidden rounded-full bg-sunken"
        >
          <div className="h-full rounded-full bg-signal transition-[width] duration-300" style={{ width: `${percent}%` }} />
        </div>
        <p className="ui-meta ui-num">
          Progress: {Math.floor(percent)}%, {formatBytes(done)} of {formatBytes(total)}
        </p>
        <p className="ui-meta ui-num">
          Speed: {formatSpeed(state.bytesPerSecond)}. {etaText(total - done, state.bytesPerSecond ?? 0)}.
        </p>
        <p className="ui-help">You can keep working while it downloads.</p>
        <div className="mt-1 flex flex-wrap gap-2">
          <button
            type="button"
            className="ui-btn ui-btn-ghost ui-btn-sm"
            onClick={cancelDownload}
            data-tip="Stop the download. The update stays on offer and can be downloaded again."
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  if (state.status === "downloaded") {
    return (
      <div className="mt-1 flex flex-col gap-2">
        <p className="text-body text-ink-2">
          ElectroFISH closes, installs version {state.version} and opens again.
        </p>
        <p className="ui-help">Your projects are kept. A backup copy is made first.</p>
        <div className="mt-1 flex flex-wrap gap-2">
          <button
            type="button"
            className="ui-btn ui-btn-primary ui-btn-sm"
            disabled={installing}
            onClick={() => void installUpdate()}
            data-tip="Save a backup copy of your projects, close the app, install the update and start it again"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            {installing ? "Preparing…" : "Restart and install"}
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-ghost ui-btn-sm"
            disabled={installing}
            onClick={hideCard}
            data-tip="Put this away. The download is kept, and Help, Check for updates brings the card back."
          >
            Later
          </button>
        </div>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="mt-1 flex flex-col gap-2">
        <p role="alert" className="text-body text-ink-2">
          {state.message || "Something went wrong while downloading the update."}
        </p>
        <div className="mt-1 flex flex-wrap gap-2">
          <button
            type="button"
            className="ui-btn ui-btn-primary ui-btn-sm"
            onClick={() => void checkForUpdates().catch(() => {})}
            data-tip="Check for the update again, then download it from the card"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Try again
          </button>
          <button
            type="button"
            className="ui-icon-btn h-7 w-7"
            aria-label="Close"
            data-tip="Put this away. Help, Check for updates tries again."
            onClick={hideCard}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  }

  // Available.
  return (
    <div className="mt-1 flex min-h-0 flex-col gap-2">
      <p className="ui-help">{facts}</p>
      <ReleaseNotes
        html={state.notes}
        label={`Release notes for version ${state.version}`}
        className="max-h-56 min-h-0"
      />
      <div className="mt-1 flex flex-wrap gap-2">
        <button
          type="button"
          className="ui-btn ui-btn-primary ui-btn-sm"
          onClick={downloadUpdate}
          data-tip="Download the new version now. Installing waits until you choose to restart."
        >
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          Update now
        </button>
        <button
          type="button"
          className="ui-btn ui-btn-ghost ui-btn-sm"
          onClick={hideCard}
          data-tip="Put this away for now. It comes back when the app next starts, or from Help, Check for updates."
        >
          Later
        </button>
        <button
          type="button"
          className="ui-btn ui-btn-ghost ui-btn-sm"
          onClick={() => state.version && skipVersion(state.version)}
          data-tip="Do not offer this version again. A newer one is still offered, and Help, Check for updates still finds this one."
        >
          Skip this version
        </button>
      </div>
    </div>
  );
}

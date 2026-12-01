import { Cable, Globe, PanelLeft, Play, Zap, type LucideIcon } from "lucide-react";
import { openHelp } from "@/lib/help-events";
import { useAdvanced } from "@/lib/project-mode";

export type EmptyWorkspaceChoice = "hvac" | "dc_bipole" | "wmm";

interface EmptyWorkspaceProps {
  onChoose: (choice: EmptyWorkspaceChoice) => void;
}

const CHOICES: { id: EmptyWorkspaceChoice; label: string; hint: string; tip: string; icon: LucideIcon }[] = [
  { id: "hvac", label: "HVAC cable", hint: "Three-phase AC, with or without magnetic armour", tip: "Create an AC cable model and open its form to set the conductors, currents and burial.", icon: Cable },
  { id: "dc_bipole", label: "DC cable", hint: "Bipole, monopole or monopole with return", tip: "Create a DC cable model and open its form to set the layout, current and location.", icon: Zap },
  { id: "wmm", label: "WMM model", hint: "Geomagnetic field on a grid or along a route", tip: "Create an Earth's field model from the World Magnetic Model, over an area or along a route.", icon: Globe },
];

const STEPS = ["Create a model", "Sweep it (optional)", "Run an analysis", "Explore the plots"];
/** Basic mode has no batches, so no sweep step. */
const BASIC_STEPS = STEPS.filter((step) => step !== "Sweep it (optional)");

/**
 * Shown in the main area while a project has no files at all, so a new user
 * sees where to start rather than two empty folders and a blank column.
 */
export function EmptyWorkspace({ onChoose }: EmptyWorkspaceProps) {
  const steps = useAdvanced() ? STEPS : BASIC_STEPS;
  return (
    <section className="ui-card w-full p-6" aria-labelledby="empty-workspace-heading">
      <h2 id="empty-workspace-heading" className="ui-title" title="Start with a model">
        Start with a model
      </h2>
      <ol className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink-3">
        {steps.map((step, i) => (
          <li key={step} className="flex items-center gap-2 whitespace-nowrap">
            <span>
              <span className="ui-num text-ink-2">{i + 1}</span> {step}
            </span>
          </li>
        ))}
      </ol>

      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        {CHOICES.map(({ id, label, hint, tip, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => onChoose(id)}
            data-tip={tip}
            className="group flex min-w-0 flex-col items-start gap-1.5 rounded-md border border-rule bg-sunken p-3 text-left hover:border-rule-strong hover:bg-raised"
          >
            <span className="flex w-full min-w-0 items-center gap-2">
              <Icon className="h-4 w-4 shrink-0 text-ink-2 group-hover:text-ink" aria-hidden="true" />
              <span className="truncate text-body font-medium text-ink" title={label}>
                {label}
              </span>
            </span>
            <span className="ui-help">{hint}</span>
          </button>
        ))}
      </div>
      <p className="ui-help mt-4">
        Not sure where to start?{" "}
        <button
          type="button"
          className="text-ink underline decoration-rule-strong underline-offset-2 hover:decoration-ink"
          onClick={() => openHelp("i-want-to")}
          data-tip="Say what you want to do and get the steps for it"
        >
          Open I want to…
        </button>{" "}
        or{" "}
        <button
          type="button"
          className="text-ink underline decoration-rule-strong underline-offset-2 hover:decoration-ink"
          onClick={() => openHelp("tour")}
          data-tip="A short walk round the screen, one part at a time"
        >
          take the tour
        </button>
        .
      </p>
    </section>
  );
}

interface NothingOpenProps {
  onNewRun?: () => void;
  sidebarHidden?: boolean;
  onShowSidebar?: () => void;
}

/** The main area when the project has files but nothing is open. */
export function NothingOpen({ onNewRun, sidebarHidden = false, onShowSidebar }: NothingOpenProps) {
  return (
    <section className="mx-auto flex max-w-lg flex-col items-center pt-24 text-center" aria-labelledby="nothing-open-heading">
      <h2 id="nothing-open-heading" className="ui-heading" title="Nothing open">
        Nothing open
      </h2>
      <p className="ui-help mt-1 max-w-[64ch]">
        Open a model, batch or run from the sidebar, or set up a new run.
      </p>
      <div className="mt-4 flex items-center gap-2">
        {sidebarHidden && onShowSidebar && (
          <button
            type="button"
            className="ui-btn ui-btn-secondary"
            onClick={onShowSidebar}
            data-tip="Bring back the sidebar with the project's models, batches and runs"
          >
            <PanelLeft className="h-4 w-4" aria-hidden="true" />
            Show sidebar
          </button>
        )}
        {onNewRun && (
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            onClick={onNewRun}
            data-tip="Open the run builder: pick a model, choose an analysis and compute the plots"
          >
            <Play className="h-4 w-4" aria-hidden="true" />
            New run
          </button>
        )}
      </div>
    </section>
  );
}

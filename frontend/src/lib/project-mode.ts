/**
 * The interface a project is shown in.
 *
 * Basic keeps to the essentials: the model files, a run with a few options,
 * and the standard plots and numbers. Advanced shows everything. The choice
 * belongs to the project (`projects.ui_mode`) and can be switched at any time;
 * switching only shows or hides things, it never changes a file or a run.
 *
 * Components read the mode with `useProjectMode()`. Outside a workspace (a
 * popped-out plot, the projects page) there is no provider and the mode is
 * advanced, so nothing is hidden there by accident.
 */

import { createContext, useContext } from "react";

export type UiMode = "basic" | "advanced";

export const UI_MODES: readonly UiMode[] = ["basic", "advanced"];

export const UI_MODE_LABELS: Record<UiMode, string> = {
  basic: "Basic",
  advanced: "Advanced",
};

export const UI_MODE_TIPS: Record<UiMode, string> = {
  basic: "Show only the essentials: the model files, a run with a few options, and the standard plots and numbers.",
  advanced:
    "Show everything: every option and plot, slices, thresholds and comparisons, figures for papers, reports, batches and the route tools.",
};

/** A stored value as a mode; anything unknown is advanced, as the backend reads it. */
export function uiModeOf(value: unknown): UiMode {
  return value === "basic" ? "basic" : "advanced";
}

export interface ProjectMode {
  mode: UiMode;
  /** True in advanced mode: the one question most components ask. */
  advanced: boolean;
  /** Switch the project to a mode. Absent where the mode cannot be changed. */
  setMode?: (mode: UiMode) => void;
}

const ADVANCED: ProjectMode = { mode: "advanced", advanced: true };

export const ProjectModeContext = createContext<ProjectMode>(ADVANCED);

export function useProjectMode(): ProjectMode {
  return useContext(ProjectModeContext);
}

/** Shorthand for `useProjectMode().advanced`. */
export function useAdvanced(): boolean {
  return useContext(ProjectModeContext).advanced;
}

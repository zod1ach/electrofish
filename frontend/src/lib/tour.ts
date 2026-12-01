/**
 * The guided tour: a short walk round the screen, one part at a time. Each
 * step points at an element marked `data-tour="<name>"`; a step whose element
 * is not on screen (no run open, the sidebar hidden) is left out, so the same
 * tour fits the project page, the run builder and a finished run.
 */

export interface TourStep {
  /** The `data-tour` name it points at; none for a step in the middle of the screen. */
  anchor?: string;
  title: string;
  body: string;
  /** Shown in advanced mode only (batches, the summary, the report). */
  advanced?: true;
  /** The body in basic mode, where the step's part of the screen offers less. */
  basicBody?: string;
}

export const TOUR_STEPS: TourStep[] = [
  {
    title: "Welcome to ElectroFISH",
    body: "This short tour shows where everything is. Move through it with the buttons or the arrow keys, and leave it at any time with Escape.",
  },
  {
    anchor: "sidebar",
    title: "Your project",
    body: "The sidebar holds the project's models: cables, WMM models (the Earth's magnetic field over an area or along a route) and seabed areas. The runs you make are listed below them.",
  },
  {
    anchor: "mode",
    title: "Basic and Advanced",
    body: "Basic shows the essentials: the models, a run with a few options, and the standard plots and numbers. Advanced shows every option, plot tool, report and batch. Switching changes nothing in the project, only what is shown.",
  },
  {
    anchor: "add-cable",
    title: "Add a model",
    body: "The plus button beside a section adds a file to it: an HVAC or DC cable, a WMM grid or line, or a bathymetry area. A file holds the inputs. It computes nothing by itself.",
  },
  {
    anchor: "file-row",
    title: "Open or run a file",
    body: "Click a file to open and edit it. Rest the pointer on it to show its buttons: play runs an analysis on it, and a cable has a button that makes a batch of variations of it.",
    basicBody: "Click a file to open and edit it. Rest the pointer on it to show its play button, which runs an analysis on it.",
  },
  {
    anchor: "filter",
    title: "Find anything",
    body: "Filter files, batches and runs by name, tag, analysis or notes.",
    basicBody: "Filter files and runs by name, tag, analysis or notes.",
  },
  {
    anchor: "new-run",
    title: "Run an analysis",
    body: "New run opens the run builder: choose the input, the analysis and its options, then press Run. Every run is kept with its results and plots.",
  },
  {
    anchor: "run-input",
    title: "1. The input",
    body: "The file or batch the run uses. Its parameters are copied into the run, so later edits to the file do not change it.",
    basicBody: "The file the run uses. Its parameters are copied into the run, so later edits to the file do not change it.",
  },
  {
    anchor: "run-analysis",
    title: "2. The analysis",
    body: "What to calculate. Only the analyses that suit the input are offered. Some need a second file, such as a route for a route profile.",
    basicBody: "What to calculate. Only the analyses that suit the input are offered.",
  },
  {
    anchor: "run-options",
    title: "3. The options",
    body: "Settings of the analysis, such as the mesh, the date of the Earth's field or the levels to report. Each has a short explanation beside it.",
    basicBody: "Settings of the analysis, such as the plot window, the date of the Earth's field or the levels to report. Each has a short explanation beside it.",
  },
  {
    anchor: "run-button",
    title: "Run it",
    body: "Starts the calculation. Progress shows here, and the plots, results, the input used and a log appear underneath when it finishes.",
  },
  {
    anchor: "run-tabs",
    title: "Plots, results, inputs and log",
    body: "Plots shows every figure the run made, Results the numbers, File info the inputs it used and their provenance, and Log what happened while it ran.",
    basicBody: "Plots shows the figures the run made and Results the numbers.",
  },
  {
    anchor: "plot-toolbar",
    title: "Working with a plot",
    body: "Rest the pointer on a plot to read values. Scroll to zoom, drag to pan, click to pin a value and double-click to reset. The bar above it holds the tools.",
  },
  {
    anchor: "plot-actions",
    title: "Analyse and export",
    body: "Analyse makes a slice, a threshold or a comparison with another run. Export saves an image, the data or a figure for a report; Pop out opens the plot in its own window.",
    basicBody: "Export saves the plot as an image or its data as a table.",
  },
  {
    anchor: "report",
    advanced: true,
    title: "A report of the run",
    body: "One document with the inputs, options, results, every figure, the methods and how to cite the software, to save as HTML or print to PDF.",
  },
  {
    anchor: "runs",
    title: "Your runs",
    body: "Every run is listed here. Click one to look at it again, run it again, or start a new run from its settings.",
  },
  {
    anchor: "summary",
    advanced: true,
    title: "The project summary",
    body: "A table of every run with its headline numbers, to sort, filter and save as CSV.",
  },
  {
    anchor: "project-menu",
    title: "Project actions",
    body: "Export the project to one file, to share it or keep a copy.",
  },
  {
    anchor: "preferences",
    title: "Units and hover help",
    body: "Choose the units field values are shown in, and whether explanations appear when the pointer rests on a control.",
  },
  {
    anchor: "help",
    title: "Help is always here",
    body: "I want to… gives the steps for whatever you want to do, the glossary explains the terms, and the user manual covers everything. Rest the pointer on any control to see what it does.",
  },
];

/**
 * The steps for a mode. Advanced keeps every step as written; basic drops the
 * advanced steps and uses each step's basic body where it has one.
 */
export function tourStepsFor(steps: readonly TourStep[], advanced: boolean): TourStep[] {
  if (advanced) return [...steps];
  return steps
    .filter((step) => !step.advanced)
    .map((step) => (step.basicBody ? { ...step, body: step.basicBody } : step));
}

/** The steps that can be shown: those whose element is on screen, and those that need none. */
export function availableSteps(steps: readonly TourStep[], isPresent: (anchor: string) => boolean): TourStep[] {
  return steps.filter((step) => !step.anchor || isPresent(step.anchor));
}

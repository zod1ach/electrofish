import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  Cable,
  Download,
  File,
  Grid3x3,
  KeyRound,
  Layers,
  MoreHorizontal,
  PanelLeft,
  PanelLeftClose,
  Play,
  Plus,
  Route,
  Search,
  Table2,
  Waves,
  X,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { AppBar } from "@/components/ui/app-bar";
import { TreeView, type TreeNode, type TreeRowContext } from "@/components/ui/tree-view";
import { WelcomeCard } from "@/components/ui/welcome-card";
import { CableTypePicker } from "@/components/ui/cable-type-picker";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyWorkspace, NothingOpen } from "@/components/ui/empty-workspace";
import { HvacForm } from "@/components/ui/hvac-form";
import { DCBipoleForm } from "@/components/ui/dc-bipole-form";
import { HoldDeleteButton } from "@/components/ui/hold-delete-button";
import { MapKeySettings } from "@/components/ui/map-key-settings";
import { Menu } from "@/components/ui/menu";
import { ProjectSummary } from "@/components/ui/project-summary";
import { ToastBoundary, useToast } from "@/components/ui/toast";
import { WMMForm } from "@/components/ui/wmm-form";
import { BathymetryForm, type BathymetryFileSnapshot } from "@/components/ui/bathymetry-form";
import { WMMTypePicker } from "@/components/ui/wmm-type-picker";
import { BatchExplorer } from "@/components/batch/batch-explorer";
import { BatchWizard } from "@/components/batch/batch-wizard";
import { RunBuilder } from "@/components/run/run-builder";
import { sendDelete, usePendingHidden, useUndoableDelete } from "@/hooks/use-undoable-delete";
import { splitRunNumber, type RunInputRef } from "@/lib/run-snapshot";
import { getAnalysis } from "@/lib/analyses";
import { exportProjectAsFile, getLocalProject, updateLocalProject } from "@/lib/local-db";
import {
  ProjectModeContext,
  UI_MODES,
  UI_MODE_LABELS,
  UI_MODE_TIPS,
  type ProjectMode,
  type UiMode,
} from "@/lib/project-mode";
import { batchDeleteHides, DELETE_RANK, deleteKey, fileDeleteHides } from "@/lib/pending-deletes";
import { clearRunCache, getRun, isRunTerminal, listRuns } from "@/lib/runs";
import { filterTree, firstOf, queryTerms } from "@/lib/tree-filter";
import type { AnalysisId, Run, RunStatus, RunSummary } from "@/types/runs";
import { getBatches } from "@/lib/batch-files";
import {
  createLocalFile,
  getLocalFileData,
  getLocalFiles,
  saveLocalFileData,
} from "@/lib/project-files";
import type {
  ProjectFile,
  FileCategory,
  BatchFolder,
  TreeNodeData,
  FileData,
  FileParams,
} from "@/types/project-files";

interface ProjectWorkspaceProps {
  projectId: string;
  projectName: string;
  onGoToProjects: () => void;
  onSelectFile: (fileId: string, fileName: string) => void;
}

/* ── Sidebar geometry ── */

const SIDEBAR_MIN = 220;
const SIDEBAR_MAX = 380;
const SIDEBAR_DEFAULT = 264;
const SIDEBAR_WIDTH_KEY = "em_sidebar_width";
const SIDEBAR_COLLAPSED_KEY = "em_sidebar_collapsed";

const clampWidth = (w: number) => Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w)));

function readSidebarWidth(): number {
  try {
    const stored = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    return Number.isFinite(stored) && stored > 0 ? clampWidth(stored) : SIDEBAR_DEFAULT;
  } catch {
    return SIDEBAR_DEFAULT; // storage unavailable (private window): use the default
  }
}

function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
  } catch {
    return false; // storage unavailable: start expanded
  }
}

/* ── Tree sections ── */

const SECTIONS: { id: FileCategory; label: string; empty: string }[] = [
  { id: "cable", label: "Cable models", empty: "No cable models yet" },
  { id: "wmm", label: "WMM models", empty: "No WMM models yet" },
  { id: "bathymetry", label: "Bathymetry", empty: "No bathymetry areas yet" },
];

/** Runs listed at first, and how many more each "Show more" adds. */
const RUNS_PAGE = 100;

const API_BASE = "/api/local-projects";

/** The sidebar filter's shortcut, as key caps: Ctrl K (⌘ K on a Mac). */
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const SEARCH_KEYS = [IS_MAC ? "⌘" : "Ctrl", "K"];

/** The "Show N more" row at the foot of the runs list. */
type RunsMoreNode = { kind: "runs-more" };
const isRunsMore = (data: unknown): data is RunsMoreNode =>
  !!data && typeof data === "object" && (data as { kind?: unknown }).kind === "runs-more";

const RUN_DOT: Record<RunStatus, string> = {
  queued: "bg-ink-3",
  running: "bg-caution animate-pulse",
  done: "bg-good",
  error: "bg-alert",
  cancelled: "bg-ink-3",
};

/** Short analysis names for the sidebar's meta line (the catalogue's are longer). */
const ANALYSIS_SHORT: Record<AnalysisId, string> = {
  "hvac-cross-section": "HVAC cross-section",
  "dc-cross-section": "DC cross-section",
  "dc-route-profile": "DC route profile",
  "dc-area-map": "DC area map",
  "wmm-grid-map": "WMM grid map",
  "wmm-line-profile": "WMM route profile",
  "bathymetry-map": "Bathymetry map",
  "batch-sweep": "Batch sweep",
};

function runStatusWord(run: RunSummary): string {
  switch (run.status) {
    case "queued":
      return "Queued";
    case "running":
      return run.progress_total > 1 ? `Running ${run.progress_done} of ${run.progress_total}` : "Running";
    case "error":
      return "Failed";
    case "cancelled":
      return "Stopped";
    default:
      return "Done";
  }
}

/** "5m ago" / "2h ago" / "3d ago" from an ISO timestamp. */
function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "";
  // SQLite `datetime('now')` has no zone marker but is UTC.
  const normalised = /[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso.replace(" ", "T")}Z`;
  const then = Date.parse(normalised);
  if (!Number.isFinite(then)) return "";
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 365) return `${days}d ago`;
  return `${Math.round(days / 365)}y ago`;
}

/** Icon and type name for a model file row. */
function fileKind(f: ProjectFile): { icon: React.ReactNode; type: string } {
  if (f.category === "cable") {
    return f.sub_type === "dc_bipole"
      ? { icon: <Zap className="h-4 w-4" />, type: "DC cable" }
      : { icon: <Cable className="h-4 w-4" />, type: "HVAC cable" };
  }
  if (f.category === "wmm") {
    return f.sub_type === "line"
      ? { icon: <Route className="h-4 w-4" />, type: "WMM line" }
      : { icon: <Grid3x3 className="h-4 w-4" />, type: "WMM grid" };
  }
  if (f.category === "bathymetry") {
    return { icon: <Waves className="h-4 w-4" />, type: "Bathymetry area" };
  }
  return { icon: <File className="h-4 w-4" />, type: "File" };
}

/** `lon,lat` lines (a WMM line's waypoints or coordinates) as points. */
function routePointsOf(params: FileParams | undefined): [number, number][] {
  const text = String(params?.waypoints || params?.coordinates || "");
  return text
    .split(/[\n;]/)
    .map((line) => line.split(",").map((v) => Number(v.trim())))
    .filter((pair) => pair.length >= 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1]))
    .map((pair) => [pair[0], pair[1]] as [number, number]);
}

/** The `ProjectFile` a tree node stands for, when it stands for one. */
function fileOfNode(nodeData: TreeNodeData | ProjectFile | undefined): ProjectFile | undefined {
  if (!nodeData) return undefined;
  if (!("kind" in nodeData)) return nodeData;
  return nodeData.kind === "file" || nodeData.kind === "batch-file" ? nodeData.file : undefined;
}

/** WMM files store their mode as a free-text param; anything but "line" is a grid. */
/** A WMM file is a line when it says so, else when the file is one, else when it has a route. */
const wmmModeOf = (params: FileParams | undefined, subType?: string | null): "grid" | "line" => {
  if (params?.mode === "line" || params?.mode === "grid") return params.mode;
  if (subType === "line" || subType === "grid") return subType;
  return String(params?.coordinates ?? "").trim() ? "line" : "grid";
};

/** Which single panel the main area shows (one panel at a time). */
type Panel = "batch" | "wizard" | "form" | "summary" | "run" | "loading" | "empty" | "idle";

/** The workspace, with somewhere to show its notices (undo, export). */
export function ProjectWorkspace(props: ProjectWorkspaceProps) {
  return (
    <ToastBoundary>
      <ProjectWorkspaceBody {...props} />
    </ToastBoundary>
  );
}

function ProjectWorkspaceBody({
  projectId,
  projectName,
  onGoToProjects,
  onSelectFile,
}: ProjectWorkspaceProps) {
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [batchFolders, setBatchFolders] = useState<BatchFolder[]>([]);
  const [loading, setLoading] = useState(true);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const toast = useToast();

  /* ── Basic or advanced ──
   * Read from the project when it opens. Until then the workspace shows the
   * basic interface, the smaller of the two, and the switch is not offered. */
  const [uiMode, setUiMode] = useState<UiMode | null>(null);
  useEffect(() => {
    let stale = false;
    setUiMode(null);
    getLocalProject(projectId)
      .then((project) => {
        if (!stale) setUiMode(project.ui_mode);
      })
      .catch(() => {
        if (!stale) setUiMode("advanced");
      });
    return () => {
      stale = true;
    };
  }, [projectId]);
  const changeMode = useCallback(
    (next: UiMode) => {
      setUiMode(next);
      updateLocalProject(projectId, { ui_mode: next }).catch(() => {
        toast.show({ tone: "error", message: "The mode could not be saved. It applies until the project is closed." });
      });
    },
    [projectId, toast],
  );
  const projectMode = useMemo<ProjectMode>(
    () => ({ mode: uiMode ?? "basic", advanced: uiMode === "advanced", setMode: changeMode }),
    [uiMode, changeMode],
  );
  const advanced = projectMode.advanced;
  const removeLater = useUndoableDelete();

  /* ── Deletes waiting out their undo window are hidden, not yet gone ── */
  const hidden = usePendingHidden();
  const visibleFiles = useMemo(
    () => (hidden.size ? files.filter((f) => !hidden.has(deleteKey.file(f.id))) : files),
    [files, hidden],
  );
  const visibleBatches = useMemo(
    () =>
      hidden.size
        ? batchFolders.filter(
            (bf) => !hidden.has(deleteKey.batch(bf.id)) && !hidden.has(deleteKey.file(bf.parent_file_id)),
          )
        : batchFolders,
    [batchFolders, hidden],
  );

  /* ── Sidebar filter ── */
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const treeBoxRef = useRef<HTMLDivElement>(null);
  const filtering = queryTerms(query).length > 0;
  const [runLimit, setRunLimit] = useState(RUNS_PAGE);
  useEffect(() => {
    setRunLimit(RUNS_PAGE);
  }, [projectId]);
  const [showHvacForm, setShowHvacForm] = useState(false);
  const [showDcForm, setShowDcForm] = useState(false);
  const [showWmmForm, setShowWmmForm] = useState(false);
  const [showBathyForm, setShowBathyForm] = useState(false);
  const [wmmCreateMode, setWmmCreateMode] = useState<"grid" | "line">("grid");
  const [activeBatch, setActiveBatch] = useState<{ folder: BatchFolder; parentFile: ProjectFile } | null>(null);
  const [showBatchWizard, setShowBatchWizard] = useState<{ parentFile: ProjectFile; parentData: FileData } | null>(null);
  const [mapKeyOpen, setMapKeyOpen] = useState(false);

  /* ── Sidebar: width and collapsed state persist per machine ── */
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(sidebarWidth));
    } catch {
      /* storage unavailable — the width just won't persist */
    }
  }, [sidebarWidth]);
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, sidebarCollapsed ? "1" : "0");
    } catch {
      /* storage unavailable — the state just won't persist */
    }
  }, [sidebarCollapsed]);

  /* ── Run panel ──
   * Held in its own state (not merged with the form flags) so the builder
   * stays mounted — hidden — while a form, batch or wizard is in front of it:
   * a running batch can take minutes and must keep polling. `runPanelKey`
   * changes only for "New run", which wants a fresh, empty builder. */
  const [runPanel, setRunPanel] = useState<{
    preset?: { input: RunInputRef; subsetFileIds?: string[] } | null;
    reviewRun?: Run | null;
  } | null>(null);
  const [runPanelKey, setRunPanelKey] = useState(0);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const visibleRuns = useMemo(
    () => (hidden.size ? runs.filter((r) => !hidden.has(deleteKey.run(r.id))) : runs),
    [runs, hidden],
  );

  /* Clear obsolete per-project `electrofish_canvas_*` entries from localStorage. */
  useEffect(() => {
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("electrofish_canvas_")) localStorage.removeItem(key);
      }
    } catch { /* storage unavailable — nothing to clean */ }
  }, []);

  /* ── Unsaved-edit guard ──
   * Forms close only through their own X, never on an outside click, and
   * every workspace navigation that would unmount an open form asks first, so
   * edits are never silently discarded. */
  const [formDirty, setFormDirty] = useState(false);
  const [pendingNav, setPendingNav] = useState<{ run: () => void } | null>(null);

  /** Run `action`, or ask to discard first when an open form has unsaved edits. */
  const guard = useCallback(
    (action: () => void) => {
      if (formDirty) {
        setPendingNav({ run: action });
        return;
      }
      action();
    },
    [formDirty],
  );

  /* ── Load files + batch folders ── */
  const loadFiles = useCallback(async () => {
    try {
      setFiles(await getLocalFiles(projectId));
      try {
        setBatchFolders(await getBatches(projectId));
      } catch {
        setBatchFolders([]);
      }
    } catch (err) {
      console.error("Failed to load files:", err);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { loadFiles(); }, [loadFiles]);

  /* ── Load runs ── */
  const loadRuns = useCallback(async () => {
    try {
      setRuns(await listRuns(projectId));
    } catch {
      setRuns([]);
    }
  }, [projectId]);

  useEffect(() => { loadRuns(); }, [loadRuns]);

  /* Keep the sidebar's status dots live while anything is queued or running,
     even when the builder that started it has been replaced by "New run". */
  const hasActiveRuns = runs.some((r) => r.status === "queued" || r.status === "running");
  useEffect(() => {
    if (!hasActiveRuns) return;
    const timer = setInterval(() => { void loadRuns(); }, 3000);
    return () => clearInterval(timer);
  }, [hasActiveRuns, loadRuns]);

  const [editingFile, setEditingFile] = useState<ProjectFile | null>(null);
  const [editingFileData, setEditingFileData] = useState<FileData | null>(null);

  const getFileData = getLocalFileData;
  const saveFileData = saveLocalFileData;

  /* WMM lines a bathymetry area can be fitted around. */
  const routeChoices = useMemo(
    () =>
      visibleFiles
        .filter((f) => f.category === "wmm" && f.sub_type === "line" && !f.batch_folder_id)
        .map((f) => ({ id: f.id, name: f.name })),
    [visibleFiles],
  );
  const getRoute = useCallback(
    async (fileId: string) => routePointsOf((await getFileData(projectId, fileId))?.params),
    [getFileData, projectId],
  );

  /* ── Navigation sequence ──
   * Opening a run or a file awaits a fetch. Without a guard, the response that
   * arrives LAST wins, so on a busy backend clicking run #4 then run #6 could
   * leave #4 on screen. Every navigation takes a new number; an async load only
   * lands if nothing newer has started since. `pendingSelectId` moves the tree
   * highlight at once, so the click is acknowledged before the data arrives. */
  const navSeq = useRef(0);
  const [pendingSelectId, setPendingSelectId] = useState<string | null>(null);

  /* ── The one visible panel ── */
  const formOpen =
    showHvacForm || showDcForm || showWmmForm || showBathyForm || (!!editingFile && !!editingFileData);
  const panel: Panel = activeBatch
    ? "batch"
    : showBatchWizard
      ? "wizard"
      : formOpen
        ? "form"
        : summaryOpen
          ? "summary"
          : runPanel
            ? "run"
            : loading
              ? "loading"
              : visibleFiles.length === 0
                ? "empty"
                : "idle";

  /** The tree row whose content is on screen (or is being loaded into it). */
  const selectedTreeId: string | null =
    pendingSelectId ?? (panel === "batch" && activeBatch
      ? `batch-${activeBatch.folder.id}`
      : panel === "form" && editingFile
        ? editingFile.id
        : panel === "wizard" && showBatchWizard
          ? showBatchWizard.parentFile.id
          : panel === "run" && runPanel?.reviewRun
            ? `run-${runPanel.reviewRun.id}`
            : null);

  /** Close every form-like panel; also supersedes any load still in flight. */
  const closeAllForms = useCallback(() => {
    navSeq.current += 1;
    setPendingSelectId(null);
    setShowHvacForm(false);
    setShowDcForm(false);
    setShowWmmForm(false);
    setShowBathyForm(false);
    setEditingFile(null);
    setEditingFileData(null);
    setActiveBatch(null);
    setShowBatchWizard(null);
    setSummaryOpen(false);
    setFormDirty(false);
  }, []);

  /* Leaving advanced closes the panels only it has. */
  useEffect(() => {
    if (advanced) return;
    setActiveBatch(null);
    setShowBatchWizard(null);
    setSummaryOpen(false);
  }, [advanced]);

  // Set all form states at once to avoid intermediate renders
  const switchToForm = useCallback((options: {
    hvac?: boolean;
    dc?: boolean;
    wmm?: boolean;
    editFile?: ProjectFile | null;
    editData?: FileData | null;
    batch?: { folder: BatchFolder; parentFile: ProjectFile } | null;
    wizard?: { parentFile: ProjectFile; parentData: FileData } | null;
  }) => {
    navSeq.current += 1;
    setPendingSelectId(null);
    setShowHvacForm(options.hvac ?? false);
    setShowDcForm(options.dc ?? false);
    setShowWmmForm(options.wmm ?? false);
    setShowBathyForm(false);
    setEditingFile(options.editFile ?? null);
    setEditingFileData(options.editData ?? null);
    setActiveBatch(options.batch ?? null);
    setShowBatchWizard(options.wizard ?? null);
    setSummaryOpen(false);
    setFormDirty(false);
  }, []);

  const openFileForEdit = async (file: ProjectFile) => {
    const seq = ++navSeq.current;
    setPendingSelectId(file.id);
    let data: FileData = {};
    try {
      data = await getFileData(projectId, file.id) ?? {};
    } catch {
      data = {};
    }
    if (seq !== navSeq.current) return; // a later click or navigation won
    switchToForm({ editFile: file, editData: data });
  };

  /* ── DC bipole map pin ──
   * `saveFileData` only persists `{name, tag, magnetic, params}`, so a pin
   * passed as a sibling field would be dropped and every reopened DC file would
   * demand a fresh pin before it could be saved again. Keys `lat`/`lng` inside
   * `params` survive the round trip and travel with the run snapshot.
   * The engine reads DC params key by key, so the two extra keys are inert. */
  const locationFromParams = (params: FileParams | undefined) => {
    const lat = Number(params?.lat);
    const lng = Number(params?.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
    return { lat, lng };
  };

  const withLocation = (
    values: Record<string, string>,
    location?: { lat: number; lng: number },
  ): Record<string, string> => {
    if (!location) {
      const { lat: _lat, lng: _lng, ...rest } = values;
      return rest;
    }
    return { ...values, lat: String(location.lat), lng: String(location.lng) };
  };

  /* ── Run panel openers ── */

  /** Open the builder on an input (empty when none given); forms step aside. */
  const openRunPanel = useCallback(
    (preset?: { input: RunInputRef; subsetFileIds?: string[] } | null) => {
      guard(() => {
        closeAllForms();
        setRunPanel({ preset: preset ?? null, reviewRun: null });
      });
    },
    [guard, closeAllForms],
  );

  /** "New run": a fresh, empty builder (a stored review or old output must not linger). */
  const startNewRun = useCallback(() => {
    guard(() => {
      closeAllForms();
      setRunPanel({ preset: null, reviewRun: null });
      setRunPanelKey((k) => k + 1);
    });
  }, [guard, closeAllForms]);

  /** The project summary: every run and its headline numbers. */
  const openSummary = useCallback(() => {
    guard(() => {
      closeAllForms();
      setSummaryOpen(true);
    });
  }, [guard, closeAllForms]);

  const exportThisProject = useCallback(async () => {
    try {
      const saved = await exportProjectAsFile(projectId, projectName);
      toast.show({ tone: "success", message: `Exported ${saved.filename}` });
    } catch (err) {
      toast.show({
        tone: "error",
        message: "Could not export the project",
        detail: err instanceof Error && err.message ? err.message : undefined,
      });
    }
  }, [projectId, projectName, toast]);

  /** Open the builder in review mode on a stored run. */
  const openRunReview = useCallback(
    async (summary: RunSummary) => {
      closeAllForms();
      const seq = ++navSeq.current;
      setPendingSelectId(`run-${summary.id}`);
      try {
        const full = await getRun(projectId, summary.id);
        if (seq !== navSeq.current) return; // a later click or navigation won
        setRunPanel({ preset: null, reviewRun: full });
      } catch (err) {
        if (seq === navSeq.current) console.error("Failed to load run:", err);
      } finally {
        if (seq === navSeq.current) setPendingSelectId(null);
      }
    },
    [projectId, closeAllForms],
  );

  /** A run was created or reached a terminal state — refresh the tree folder. */
  const handleRunCreated = useCallback(
    (run: Run) => {
      setRuns((prev) => {
        const without = prev.filter((r) => r.id !== run.id);
        return [run, ...without];
      });
      void loadRuns();
      // Batch runs write peak values back onto their files.
      if (run.input_kind === "batch" && isRunTerminal(run.status)) {
        void loadFiles();
      }
    },
    [loadRuns, loadFiles],
  );

  const startCreate = (kind: "hvac" | "dc_bipole" | "wmm-grid" | "wmm-line" | "bathymetry") => {
    guard(() => {
      closeAllForms();
      if (kind === "hvac") setShowHvacForm(true);
      else if (kind === "dc_bipole") setShowDcForm(true);
      else if (kind === "bathymetry") setShowBathyForm(true);
      else {
        setWmmCreateMode(kind === "wmm-line" ? "line" : "grid");
        setShowWmmForm(true);
      }
    });
  };

  /* ── File tags, for the filter ──
   * A file's tag lives in its data, which the file list leaves out. The tags
   * are read once the filter is first used, and again for a file saved since. */
  const [fileTags, setFileTags] = useState<Record<string, { tag: string; at: string }>>({});
  useEffect(() => {
    if (!filtering) return;
    const stale = visibleFiles.filter(
      (f) => !f.batch_folder_id && fileTags[f.id]?.at !== f.updated_at,
    );
    if (stale.length === 0) return;
    let cancelled = false;
    void Promise.all(
      stale.map(async (f) => {
        let tag = "";
        try {
          tag = (await getFileData(projectId, f.id))?.tag ?? "";
        } catch {
          /* unreadable: the file is still found by its name */
        }
        return [f.id, { tag, at: f.updated_at }] as const;
      }),
    ).then((entries) => {
      if (!cancelled) setFileTags((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
    });
    return () => {
      cancelled = true;
    };
  }, [filtering, visibleFiles, fileTags, getFileData, projectId]);

  /* ── Build tree data (with batch folders under parent files) ── */
  const treeData: TreeNode[] = useMemo(() => {
    // Only show root files (not batch-generated ones)
    const rootFiles = visibleFiles.filter((f) => !f.batch_folder_id);

    return SECTIONS.map((section) => {
      const sectionFiles = rootFiles.filter((f) => f.category === section.id);
      const children: TreeNode[] = sectionFiles.map((f, index) => {
        const kind = fileKind(f);
        /* Batches belong to the advanced interface; basic lists the files alone. */
        const batchChildren: TreeNode[] = (advanced ? visibleBatches : [])
          .filter((bf) => bf.parent_file_id === f.id)
          .map((bf) => ({
            id: `batch-${bf.id}`,
            label: bf.name,
            keywords: `${bf.tag} batch`,
            title: `${bf.name}, a batch of ${bf.total_runs} runs`,
            icon: <Layers className="h-4 w-4" />,
            data: { kind: "batch-folder" as const, folder: bf, parentFile: f } satisfies TreeNodeData,
          }));

        return {
          id: f.id,
          label: f.name,
          keywords: `${fileTags[f.id]?.tag ?? ""} ${kind.type}`,
          title: `${f.name}, ${kind.type}`,
          ariaLabel: `${f.name}, ${kind.type}`,
          icon: kind.icon,
          tour: index === 0 && section.id === "cable" ? "file-row" : undefined,
          data: { kind: "file" as const, file: f } satisfies TreeNodeData,
          // Only add children array if there are batch folders (otherwise node stays a leaf)
          ...(batchChildren.length > 0 ? { children: batchChildren } : {}),
        };
      });
      return { id: `folder-${section.id}`, label: section.label, children };
    });
  }, [visibleFiles, visibleBatches, fileTags, advanced]);

  /* ── Runs section — newest first, every run (a page at a time) ── */
  const runsFolder: TreeNode = useMemo(() => {
    const ordered = [...visibleRuns].sort(
      (a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""),
    );
    const children: TreeNode[] = ordered.map((run) => ({
      id: `run-${run.id}`,
      label: run.name,
      keywords: [
        ANALYSIS_SHORT[run.analysis],
        getAnalysis(run.analysis)?.label,
        run.input_label,
        runStatusWord(run),
        run.notes,
      ]
        .filter(Boolean)
        .join(" "),
      ariaLabel: `${run.name}, ${runStatusWord(run).toLowerCase()}`,
      twoLine: true,
      icon: <span className={cn("ui-dot h-2 w-2", RUN_DOT[run.status] ?? "bg-ink-3")} />,
      data: { kind: "run" as const, run } satisfies TreeNodeData,
    }));
    return {
      id: "folder-runs",
      label: "Runs",
      flatList: true,
      data: { kind: "runs-folder" as const } satisfies TreeNodeData,
      children,
    };
  }, [visibleRuns]);

  /* The filter narrows everything; the runs list then shows a page at a time. */
  const filtered = useMemo(() => filterTree([...treeData, runsFolder], query), [treeData, runsFolder, query]);
  const runsShown = filtered.nodes.find((n) => n.id === "folder-runs")?.children?.length ?? 0;
  const fullTree = useMemo(
    () =>
      filtered.nodes.map((node) => {
        if (node.id !== "folder-runs") return node;
        const { shown, hidden: more } = firstOf(node.children ?? [], runLimit);
        if (more === 0) return node;
        const next = Math.min(more, RUNS_PAGE);
        return {
          ...node,
          children: [
            ...shown,
            {
              id: "run-more",
              label: `Show ${next} more`,
              title: `Runs not listed yet: ${more}`,
              ariaLabel: `Show ${next} more runs`,
              data: { kind: "runs-more" } satisfies RunsMoreNode,
            },
          ],
        };
      }),
    [filtered, runLimit],
  );

  const handleNodeClick = (node: TreeNode) => {
    if (!node.data) return;
    if (isRunsMore(node.data)) {
      setRunLimit((limit) => limit + RUNS_PAGE);
      return;
    }
    guard(() => { void openNode(node); });
  };

  const openNode = async (node: TreeNode) => {
    const nodeData = node.data as TreeNodeData | ProjectFile;
    if ("kind" in nodeData) {
      if (nodeData.kind === "runs-folder") return;
      if (nodeData.kind === "run") {
        await openRunReview(nodeData.run);
        return;
      }
      if (nodeData.kind === "batch-folder") {
        switchToForm({ batch: { folder: nodeData.folder, parentFile: nodeData.parentFile } });
        return;
      }
      if (nodeData.kind === "file") {
        const file = nodeData.file;
        if (file.category === "cable" || file.category === "wmm" || file.category === "bathymetry") {
          await openFileForEdit(file);
        } else {
          onSelectFile(file.id, file.name);
        }
        return;
      }
    }

    const file = nodeData as ProjectFile;
    if (file.category === "cable" || file.category === "wmm" || file.category === "bathymetry") {
      await openFileForEdit(file);
    } else {
      onSelectFile(file.id, file.name);
    }
  };

  /* ── Tree renderers ── */

  /* While filtering, a section counts its matches; the runs list counts runs, not the "Show more" row. */
  const sectionCount = (node: TreeNode) =>
    node.id === "folder-runs" ? (filtering ? runsShown : visibleRuns.length) : (node.children?.length ?? 0);

  const renderSectionAside = (node: TreeNode, ctx: TreeRowContext) => (
    <>
      <span
        className="ui-chip ui-num"
        title={`${node.label}: ${sectionCount(node)}`}
        data-tip={filtering ? "How many items in this section match the filter" : "How many items this section holds"}
      >
        {sectionCount(node)}
      </span>
      {node.id === "folder-cable" && (
        <CableTypePicker tabIndex={ctx.tabIndex} onSelect={(subType) => startCreate(subType)} />
      )}
      {node.id === "folder-wmm" && (
        <WMMTypePicker tabIndex={ctx.tabIndex} onSelect={(mode) => startCreate(mode === "line" ? "wmm-line" : "wmm-grid")} />
      )}
      {node.id === "folder-bathymetry" && (
        <button
          type="button"
          onClick={() => startCreate("bathymetry")}
          tabIndex={ctx.tabIndex}
          className="ui-icon-btn h-6 w-6"
          aria-label="New bathymetry area"
          title="New bathymetry area"
          data-tip="Add a seabed depth area from the built-in world relief, to map water depth over a box"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
      {node.id === "folder-runs" && (
        <button
          type="button"
          onClick={startNewRun}
          tabIndex={ctx.tabIndex}
          data-tour="runs"
          className="ui-icon-btn h-6 w-6"
          aria-label="New run"
          title="New run"
          data-tip="Set up a new analysis run: choose a model, an analysis and its options, then compute"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </>
  );

  const renderEmpty = (node: TreeNode) => (
    <span className="ui-meta whitespace-nowrap">
      {node.id === "folder-runs"
        ? "No runs yet"
        : SECTIONS.find((s) => `folder-${s.id}` === node.id)?.empty ?? "Empty"}
    </span>
  );

  const renderLabel = (node: TreeNode) => {
    if (isRunsMore(node.data)) {
      return (
        <span className="block truncate text-label text-ink-2" title={node.title}>
          {node.label}
        </span>
      );
    }
    const nodeData = node.data as TreeNodeData | ProjectFile | undefined;
    if (nodeData && "kind" in nodeData && nodeData.kind === "run") {
      const run = nodeData.run;
      const when = relativeTime(run.created_at);
      const analysis = ANALYSIS_SHORT[run.analysis] ?? getAnalysis(run.analysis)?.label ?? run.analysis;
      const meta = [analysis, run.status === "done" ? null : runStatusWord(run), when]
        .filter(Boolean)
        .join(", ");
      // Auto-names end in the run number ("…: Cross-section field map 3"),
      // and that number is the only thing telling sibling runs apart. Truncate
      // the middle, never the number.
      const { head, tail } = splitRunNumber(run.name);
      return (
        <span className="flex min-w-0 flex-col">
          <span className="flex min-w-0" title={run.name}>
            <span className="min-w-0 truncate">{head}</span>
            {tail && <span className="shrink-0 whitespace-pre ui-num">{tail}</span>}
          </span>
          <span className="truncate text-meta text-ink-3" title={meta}>
            {meta}
          </span>
        </span>
      );
    }
    return (
      <span className="block truncate" title={node.title ?? node.label}>
        {node.label}
      </span>
    );
  };

  const renderTrailing = (node: TreeNode) => {
    const nodeData = node.data as TreeNodeData | undefined;
    if (nodeData && "kind" in nodeData && nodeData.kind === "batch-folder") {
      return (
        <span
          className="ui-num text-meta text-ink-3 whitespace-nowrap"
          data-tip="How many cable variants this batch holds, one for each combination of swept values"
        >
          {nodeData.folder.total_runs} {nodeData.folder.total_runs === 1 ? "Run" : "Runs"}
        </span>
      );
    }
    return null;
  };

  /* ── Deletes: hidden at once, sent after the undo window (lib/pending-deletes) ── */

  const deleteRunLater = (run: RunSummary) => {
    removeLater({
      key: deleteKey.run(run.id),
      name: run.name,
      hides: [deleteKey.run(run.id)],
      rank: DELETE_RANK.run,
      send: async (options) => {
        clearRunCache(projectId, run.id);
        await sendDelete(`${API_BASE}/${projectId}/runs/${run.id}`, options);
      },
      onDone: () => setRuns((prev) => prev.filter((r) => r.id !== run.id)),
    });
    setRunPanel((prev) => (prev?.reviewRun?.id === run.id ? null : prev));
  };

  const deleteBatchLater = (folder: BatchFolder) => {
    removeLater({
      key: deleteKey.batch(folder.id),
      name: folder.name,
      hides: batchDeleteHides(folder.id, files),
      rank: DELETE_RANK.batch,
      send: (options) => sendDelete(`${API_BASE}/${projectId}/batches/${folder.id}`, options),
      onDone: () => {
        setBatchFolders((prev) => prev.filter((bf) => bf.id !== folder.id));
        setFiles((prev) => prev.filter((f) => f.batch_folder_id !== folder.id));
      },
    });
    if (activeBatch?.folder.id === folder.id) setActiveBatch(null);
    if (editingFile?.batch_folder_id === folder.id) {
      setEditingFile(null);
      setEditingFileData(null);
      setFormDirty(false);
    }
  };

  const deleteFileLater = (file: ProjectFile) => {
    const folderIds = new Set(batchFolders.filter((bf) => bf.parent_file_id === file.id).map((bf) => bf.id));
    removeLater({
      key: deleteKey.file(file.id),
      name: file.name,
      hides: fileDeleteHides(file.id, batchFolders, files),
      rank: DELETE_RANK.file,
      send: async (options) => {
        await sendDelete(`${API_BASE}/${projectId}/files/${file.id}`, options);
      },
      onDone: () => {
        setFiles((prev) => prev.filter((f) => f.id !== file.id && !(f.batch_folder_id && folderIds.has(f.batch_folder_id))));
        setBatchFolders((prev) => prev.filter((bf) => bf.parent_file_id !== file.id));
      },
    });
    /* Panels showing the file, or something made from it, close now. */
    if (editingFile?.id === file.id || (editingFile?.batch_folder_id && folderIds.has(editingFile.batch_folder_id))) {
      setEditingFile(null);
      setEditingFileData(null);
      setFormDirty(false);
    }
    if (activeBatch?.parentFile.id === file.id) setActiveBatch(null);
    if (showBatchWizard?.parentFile.id === file.id) setShowBatchWizard(null);
  };

  const actionBtn = "ui-icon-btn h-6 w-6 text-ink-3";

  const renderActions = (node: TreeNode, ctx: TreeRowContext) => {
    if (!node.data) return null;
    const nodeData = node.data as TreeNodeData | ProjectFile;
    if ("kind" in nodeData && nodeData.kind === "runs-folder") return null;

    // Run entries: hold-to-delete only (clicking the row opens review).
    if ("kind" in nodeData && nodeData.kind === "run") {
      const run = nodeData.run;
      return (
        <HoldDeleteButton
          label={`run "${run.name}"`}
          tabIndex={ctx.tabIndex}
          onDelete={() => deleteRunLater(run)}
          holdDuration={3000}
        />
      );
    }

    // Batch folder rows: run + delete
    if ("kind" in nodeData && nodeData.kind === "batch-folder") {
      const parentFile = files.find((f) => f.id === nodeData.folder.parent_file_id);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              if (!parentFile) return;
              openRunPanel({
                input: { kind: "batch", folder: nodeData.folder, parentFile },
              });
            }}
            disabled={!parentFile}
            tabIndex={ctx.tabIndex}
            className={actionBtn}
            aria-label={`Run the batch "${nodeData.folder.name}"`}
            title="Run this batch"
            data-tip="Open the run builder with this batch as the input, to run an analysis on every variant"
          >
            <Play className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <HoldDeleteButton
            label={`batch "${nodeData.folder.name}"`}
            tabIndex={ctx.tabIndex}
            onDelete={() => deleteBatchLater(nodeData.folder)}
            holdDuration={3000}
          />
        </>
      );
    }

    const file = fileOfNode(nodeData);
    if (!file) return null;

    return (
      <>
        {/* Run — opens the builder with this file as Input */}
        <button
          type="button"
          onClick={() => openRunPanel({ input: { kind: "file", file } })}
          tabIndex={ctx.tabIndex}
          className={actionBtn}
          aria-label={`Run an analysis on "${file.name}"`}
          title="Run an analysis"
          data-tip="Open the run builder with this model as the input, to compute its plots"
        >
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        {/* Batch: cable files only */}
        {advanced && file.category === "cable" && !file.batch_folder_id && (
          <button
            type="button"
            onClick={() => {
              guard(() => {
                void (async () => {
                  const seq = ++navSeq.current;
                  let data: FileData = {};
                  try {
                    data = await getFileData(projectId, file.id) ?? {};
                  } catch { /* use empty */ }
                  if (seq !== navSeq.current) return; // superseded by a later click
                  switchToForm({ wizard: { parentFile: file, parentData: data } });
                })();
              });
            }}
            tabIndex={ctx.tabIndex}
            className={actionBtn}
            aria-label={`Create a batch from "${file.name}"`}
            title="Create a batch"
            data-tip="Make many copies of this cable with parameters swept over ranges, to compare them in one run"
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
        <HoldDeleteButton
          label={`file "${file.name}"`}
          tabIndex={ctx.tabIndex}
          onDelete={() => deleteFileLater(file)}
          holdDuration={3000}
        />
      </>
    );
  };

  /* ── Ctrl+K (⌘K) jumps to the sidebar filter, opening the sidebar if needed ── */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (document.querySelector('[aria-modal="true"]')) return; // a dialog owns the keyboard
      e.preventDefault();
      setSidebarCollapsed(false);
      setTimeout(() => {
        searchRef.current?.focus();
        searchRef.current?.select();
      }, 0);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ── Panel width wrappers (forms ≤ 880 px, builder/explorer ≤ 1600 px) ── */
  const narrow = "mx-auto w-full min-w-0 max-w-[880px] px-6 py-6";
  const wide = "mx-auto w-full min-w-0 max-w-[1600px] px-6 py-6";

  return (
    <ProjectModeContext.Provider value={projectMode}>
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-abyss text-ink">
      <AppBar
        crumbs={[
          { label: "Projects", onClick: () => guard(onGoToProjects) },
          { label: projectName },
        ]}
        actions={
          <>
            {uiMode && (
              <div className="ui-segmented mr-1.5" role="group" aria-label="Mode" data-tour="mode">
                {UI_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className="ui-segment"
                    aria-pressed={uiMode === m}
                    data-tip={UI_MODE_TIPS[m]}
                    onClick={() => {
                      if (m !== uiMode) guard(() => changeMode(m));
                    }}
                  >
                    {UI_MODE_LABELS[m]}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={startNewRun}
              className="ui-btn ui-btn-secondary ui-btn-sm"
              data-tip="Set up a new analysis run: pick a model, choose an analysis and compute its plots"
              data-tour="new-run"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              New run
            </button>
            {advanced && (
              <button
                type="button"
                onClick={openSummary}
                className={cn(
                  "ui-btn ui-btn-ghost ui-btn-sm",
                  panel === "summary" && "bg-raised text-ink",
                )}
                aria-pressed={panel === "summary"}
                data-tip="List every run in this project with its headline numbers, to compare and sort them"
                data-tour="summary"
              >
                <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                Summary
              </button>
            )}
            <Menu
              label="Project"
              icon={MoreHorizontal}
              iconOnly
              dataTour="project-menu"
              className="h-8 w-8"
              tip="More actions for this project"
              items={[
                {
                  label: "Export project…",
                  icon: Download,
                  tip: "Save the whole project to one file to share it or keep a copy",
                  onSelect: () => void exportThisProject(),
                },
              ]}
            />
            <span className="mx-1.5 h-4 w-px bg-rule" aria-hidden="true" />
            <button
              type="button"
              onClick={() => setMapKeyOpen(true)}
              className="ui-icon-btn h-8 w-8"
              aria-label="Map key"
              title="Map key (Maptiler)"
              data-tip="Enter your free Maptiler key so the maps show a background. The calculations do not need it."
            >
              <KeyRound className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setSidebarCollapsed((v) => !v)}
              className="ui-icon-btn h-8 w-8"
              aria-label={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
              aria-expanded={!sidebarCollapsed}
              aria-controls="workspace-sidebar"
              title={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
              data-tip={
                sidebarCollapsed
                  ? "Bring back the list of models, batches and runs"
                  : "Hide the list of models, batches and runs to give the main area more room"
              }
            >
              {sidebarCollapsed ? (
                <PanelLeft className="h-4 w-4" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </>
        }
      />
      <WelcomeCard />

      <div className="flex min-h-0 flex-1">
        {/* ── Sidebar ── */}
        {!sidebarCollapsed && (
          <aside
            id="workspace-sidebar"
            data-tour="sidebar"
            aria-label={`${projectName} contents`}
            style={{ width: sidebarWidth }}
            className="relative flex shrink-0 flex-col border-r border-rule bg-panel"
          >
            <SidebarFilter
              inputRef={searchRef}
              value={query}
              onChange={setQuery}
              onLeaveDown={() =>
                treeBoxRef.current?.querySelector<HTMLElement>('[role="treeitem"]')?.focus()
              }
            />
            <div ref={treeBoxRef} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 py-3">
              {loading ? (
                <div className="flex flex-col gap-1.5 px-1" role="status" aria-label="Loading files">
                  {[72, 56, 64, 48].map((w) => (
                    <div key={w} className="h-6 animate-pulse rounded-md bg-raised/70" style={{ width: `${w}%` }} />
                  ))}
                </div>
              ) : (
                <>
                  {filtering && fullTree.length === 0 && (
                    <div className="flex flex-col items-start gap-2 px-1.5 pt-1" role="status">
                      <span className="text-body text-ink-2">No matches</span>
                      <span className="ui-help">
                        Nothing here has &ldquo;{query.trim()}&rdquo; in its name, tag, analysis or notes.
                      </span>
                      <button
                        type="button"
                        className="ui-btn ui-btn-ghost ui-btn-sm -ml-1"
                        onClick={() => setQuery("")}
                        data-tip="Empty the filter box and show everything again"
                      >
                        Clear the filter
                      </button>
                    </div>
                  )}
                  {/* Kept mounted with no rows while nothing matches, so the
                      folders the user opened are still open afterwards. */}
                  <TreeView
                    data={fullTree}
                    ariaLabel={`${projectName} files`}
                    selectedId={selectedTreeId}
                    onNodeClick={handleNodeClick}
                    defaultExpandedIds={[...SECTIONS.map((s) => `folder-${s.id}`), "folder-runs"]}
                    forceExpandedIds={filtering ? filtered.expand : undefined}
                    renderSectionAside={renderSectionAside}
                    renderEmpty={renderEmpty}
                    renderLabel={renderLabel}
                    renderTrailing={renderTrailing}
                    renderActions={renderActions}
                  />
                </>
              )}
            </div>
            <SidebarResizeHandle width={sidebarWidth} onChange={setSidebarWidth} />
          </aside>
        )}

        {/* ── Main area: exactly one panel visible ── */}
        <main className="min-w-0 flex-1 overflow-y-auto" aria-label="Workspace">
          {panel === "empty" && (
            <div className={narrow}>
              <EmptyWorkspace
                onChoose={(choice) =>
                  startCreate(choice === "wmm" ? "wmm-grid" : choice)
                }
              />
            </div>
          )}

          {panel === "idle" && (
            <div className="px-6">
              <NothingOpen
                onNewRun={startNewRun}
                sidebarHidden={sidebarCollapsed}
                onShowSidebar={() => setSidebarCollapsed(false)}
              />
            </div>
          )}

          {panel === "summary" && (
            <div className={wide}>
              <ProjectSummary
                projectId={projectId}
                projectName={projectName}
                runs={runs}
                hidden={hidden}
                onOpenRun={(run) => void openRunReview(run)}
                onClose={() => setSummaryOpen(false)}
              />
            </div>
          )}

          {/* Run Builder — stays mounted (hidden) behind other panels so a
              running batch keeps polling; `key` changes only for "New run". */}
          {runPanel && (
            <div className={cn(wide, panel !== "run" && "hidden")}>
              <RunBuilder
                key={runPanelKey}
                projectId={projectId}
                files={visibleFiles}
                batchFolders={visibleBatches}
                existingRuns={visibleRuns}
                preset={runPanel.preset ?? null}
                reviewRun={runPanel.reviewRun ?? null}
                getFileData={getFileData}
                onRunCreated={handleRunCreated}
                onEditFile={openFileForEdit}
                onOpenRun={(created) => {
                  handleRunCreated(created);
                  void openRunReview(created);
                }}
              />
            </div>
          )}

          {panel === "form" && (
            <div className={narrow}>
              {/* HVAC Create */}
              {showHvacForm && (
                <HvacForm
                  onClose={() => { setShowHvacForm(false); setFormDirty(false); }}
                  onDirtyChange={setFormDirty}
                  onSave={async (data) => {
                    const file = await createLocalFile(projectId, "cable", "hvac");
                    await saveFileData(projectId, file.id, {
                      name: data.name, tag: data.tag, magnetic: data.magnetic, params: data.values, units: data.units,
                    });
                    setFiles((prev) => [...prev, file]);
                    await loadFiles();
                  }}
                />
              )}

              {/* HVAC Edit */}
              {editingFile && editingFileData && editingFile.category === "cable" && editingFile.sub_type === "hvac" && (
                <HvacForm
                  key={editingFile.id}
                  onClose={() => { setEditingFile(null); setEditingFileData(null); setFormDirty(false); }}
                  onDirtyChange={setFormDirty}
                  existingFile={{
                    name: editingFileData.name ?? editingFile.name,
                    tag: editingFileData.tag ?? "",
                    magnetic: editingFileData.magnetic ?? false,
                    values: editingFileData.params ?? {},
                    units: editingFileData.units,
                  }}
                  onSave={async (data) => {
                    await saveFileData(projectId, editingFile.id, {
                      name: data.name, tag: data.tag, magnetic: data.magnetic, params: data.values, units: data.units,
                    });
                    await loadFiles();
                  }}
                />
              )}

              {/* DC Bipole Create */}
              {showDcForm && (
                <DCBipoleForm
                  onClose={() => { setShowDcForm(false); setFormDirty(false); }}
                  onDirtyChange={setFormDirty}
                  onSave={async (data) => {
                    const file = await createLocalFile(projectId, "cable", "dc_bipole");
                    await saveFileData(projectId, file.id, {
                      name: data.name, tag: data.tag, params: withLocation(data.values, data.location), units: data.units,
                    });
                    setFiles((prev) => [...prev, file]);
                    await loadFiles();
                  }}
                />
              )}

              {/* DC Bipole Edit */}
              {editingFile && editingFileData && editingFile.category === "cable" && editingFile.sub_type === "dc_bipole" && (
                <DCBipoleForm
                  key={editingFile.id}
                  onClose={() => { setEditingFile(null); setEditingFileData(null); setFormDirty(false); }}
                  onDirtyChange={setFormDirty}
                  existingFile={{
                    name: editingFileData.name ?? editingFile.name,
                    tag: editingFileData.tag ?? "",
                    values: editingFileData.params ?? {},
                    // The pin lives in `params` so it travels with the run snapshot.
                    location: locationFromParams(editingFileData.params),
                    units: editingFileData.units,
                  }}
                  onSave={async (data) => {
                    await saveFileData(projectId, editingFile.id, {
                      name: data.name, tag: data.tag, params: withLocation(data.values, data.location), units: data.units,
                    });
                    await loadFiles();
                  }}
                />
              )}

              {/* WMM Create */}
              {showWmmForm && (
                <WMMForm
                  onClose={() => { setShowWmmForm(false); setFormDirty(false); }}
                  onDirtyChange={setFormDirty}
                  initialMode={wmmCreateMode}
                  onSave={async (data) => {
                    const file = await createLocalFile(projectId, "wmm", wmmCreateMode);
                    await saveFileData(projectId, file.id, {
                      name: data.name, tag: data.tag,
                      params: { ...data.values, mode: data.mode, coordinates: data.coordinates ?? "", waypoints: data.waypoints ?? "" },
                    });
                    setFiles((prev) => [...prev, file]);
                    await loadFiles();
                  }}
                />
              )}

              {/* Bathymetry Create */}
              {showBathyForm && (
                <BathymetryForm
                  onClose={() => { setShowBathyForm(false); setFormDirty(false); }}
                  onDirtyChange={setFormDirty}
                  routes={routeChoices}
                  getRoute={getRoute}
                  onSave={async (data: BathymetryFileSnapshot) => {
                    const file = await createLocalFile(projectId, "bathymetry");
                    await saveFileData(projectId, file.id, { name: data.name, tag: data.tag, params: data.values });
                    setFiles((prev) => [...prev, file]);
                    await loadFiles();
                  }}
                />
              )}

              {/* Bathymetry Edit */}
              {editingFile && editingFileData && editingFile.category === "bathymetry" && (
                <BathymetryForm
                  key={editingFile.id}
                  onClose={() => { setEditingFile(null); setEditingFileData(null); setFormDirty(false); }}
                  onDirtyChange={setFormDirty}
                  routes={routeChoices}
                  getRoute={getRoute}
                  existingFile={{
                    name: editingFileData.name ?? editingFile.name,
                    tag: editingFileData.tag ?? "",
                    values: editingFileData.params ?? {},
                  }}
                  onSave={async (data: BathymetryFileSnapshot) => {
                    await saveFileData(projectId, editingFile.id, { name: data.name, tag: data.tag, params: data.values });
                    await loadFiles();
                  }}
                />
              )}

              {/* WMM Edit */}
              {editingFile && editingFileData && editingFile.category === "wmm" && (
                <WMMForm
                  key={editingFile.id}
                  onClose={() => { setEditingFile(null); setEditingFileData(null); setFormDirty(false); }}
                  onDirtyChange={setFormDirty}
                  existingFile={{
                    name: editingFileData.name ?? editingFile.name,
                    tag: editingFileData.tag ?? "",
                    mode: wmmModeOf(editingFileData.params, editingFile.sub_type),
                    values: editingFileData.params ?? {},
                    coordinates: editingFileData.params?.coordinates ?? "",
                    waypoints: editingFileData.params?.waypoints ?? "",
                  }}
                  onSave={async (data) => {
                    await saveFileData(projectId, editingFile.id, {
                      name: data.name, tag: data.tag,
                      params: { ...data.values, mode: data.mode, coordinates: data.coordinates ?? "", waypoints: data.waypoints ?? "" },
                    });
                    await loadFiles();
                  }}
                />
              )}
            </div>
          )}

          {/* Batch Explorer */}
          {panel === "batch" && activeBatch && (
            <div className={wide}>
              <BatchExplorer
                key={activeBatch.folder.id}
                projectId={projectId}
                batchFolder={activeBatch.folder}
                parentFile={activeBatch.parentFile}
                onClose={() => switchToForm({})}
                onFileOpen={async (fileId) => {
                  const file = files.find((f) => f.id === fileId);
                  if (file) await openFileForEdit(file);
                }}
                onRunSelected={(fileIds) => {
                  const { folder, parentFile } = activeBatch;
                  openRunPanel({
                    input: { kind: "batch", folder, parentFile },
                    subsetFileIds: fileIds,
                  });
                }}
              />
            </div>
          )}

          {/* Batch Wizard */}
          {panel === "wizard" && showBatchWizard && (
            <div className={narrow}>
              <BatchWizard
                projectId={projectId}
                parentFile={showBatchWizard.parentFile}
                parentFileData={showBatchWizard.parentData}
                onClose={() => switchToForm({})}
                onCreated={() => {
                  switchToForm({});
                  loadFiles();
                }}
              />
            </div>
          )}
        </main>
      </div>

      {/* Navigating away from a form with unsaved edits asks first. */}
      <ConfirmDialog
        open={!!pendingNav}
        mode="standard"
        title="Discard changes?"
        tone="danger"
        message="This file has unsaved edits. Leaving now throws them away."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        onClose={() => setPendingNav(null)}
        onConfirm={() => {
          const next = pendingNav;
          setPendingNav(null);
          setFormDirty(false);
          next?.run();
        }}
      />

      <MapKeySettings open={mapKeyOpen} onClose={() => setMapKeyOpen(false)} />
    </div>
    </ProjectModeContext.Provider>
  );
}

/* ── Sidebar filter ──
 * Narrows the tree as you type (name, tag, analysis, notes). Escape clears
 * it (or leaves the box when it is already empty), ↓ moves into the tree,
 * and Ctrl+K (⌘K) comes back to it from anywhere in the workspace. */
function SidebarFilter({
  inputRef,
  value,
  onChange,
  onLeaveDown,
}: {
  inputRef: React.RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (value: string) => void;
  onLeaveDown: () => void;
}) {
  const shortcut = SEARCH_KEYS.join(" ");
  return (
    <div className="shrink-0 border-b border-rule px-2 py-2">
      <div className="relative flex min-w-0 items-center" data-tour="filter">
        <Search className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-ink-3" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          role="searchbox"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (value) onChange("");
              else e.currentTarget.blur();
            } else if (e.key === "ArrowDown") {
              e.preventDefault();
              onLeaveDown();
            }
          }}
          placeholder="Filter"
          aria-label="Filter files, batches and runs"
          aria-keyshortcuts={IS_MAC ? "Meta+K" : "Control+K"}
          data-tip="Type to show only the models, batches and runs whose name, tag, analysis or notes match"
          data-tip-keys={shortcut}
          autoComplete="off"
          spellCheck={false}
          className="ui-input h-7 pl-7 pr-16 text-label"
        />
        {value ? (
          <button
            type="button"
            onClick={() => {
              onChange("");
              inputRef.current?.focus();
            }}
            className="ui-icon-btn absolute right-1 h-5 w-5"
            aria-label="Clear the filter"
            data-tip="Empty the filter box and show everything again"
            data-tip-keys="Esc"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : (
          <span className="pointer-events-none absolute right-1.5 flex items-center gap-0.5" aria-hidden="true">
            {SEARCH_KEYS.map((key) => (
              <kbd key={key} className="ui-kbd">
                {key}
              </kbd>
            ))}
          </span>
        )}
      </div>
    </div>
  );
}

/* ── Sidebar resize handle ──
 * Drag (pointer capture), arrow keys (±8 px, Shift ±32 px), Home / End for
 * the limits, double-click to reset. A hairline appears on hover; the active
 * drag and keyboard focus show it in the signal colour. */
function SidebarResizeHandle({
  width,
  onChange,
}: {
  width: number;
  onChange: React.Dispatch<React.SetStateAction<number>>;
}) {
  const [dragging, setDragging] = useState(false);
  const start = useRef({ x: 0, w: 0 });

  useEffect(() => {
    if (!dragging) return;
    const { cursor, userSelect } = document.body.style;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = cursor;
      document.body.style.userSelect = userSelect;
    };
  }, [dragging]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 32 : 8;
    let next: ((w: number) => number) | null = null;
    if (e.key === "ArrowLeft") next = (w) => w - step;
    else if (e.key === "ArrowRight") next = (w) => w + step;
    else if (e.key === "Home") next = () => SIDEBAR_MIN;
    else if (e.key === "End") next = () => SIDEBAR_MAX;
    if (next === null) return;
    e.preventDefault();
    const update = next;
    // Functional update: auto-repeat can fire several keys between renders.
    onChange((w) => clampWidth(update(w)));
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuenow={width}
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      tabIndex={0}
      data-tip="Drag to make the sidebar wider or narrower. Double-click to return it to its usual width."
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        start.current = { x: e.clientX, w: width };
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (!dragging) return;
        onChange(clampWidth(start.current.w + e.clientX - start.current.x));
      }}
      onPointerUp={(e) => {
        if (!dragging) return;
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
        setDragging(false);
      }}
      onPointerCancel={() => setDragging(false)}
      onDoubleClick={() => onChange(SIDEBAR_DEFAULT)}
      onKeyDown={onKeyDown}
      className="group absolute inset-y-0 -right-1.5 z-10 w-3 cursor-col-resize touch-none outline-none focus-visible:shadow-none"
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 transition-colors duration-150",
          dragging
            ? "w-0.5 bg-signal/70"
            : "w-px bg-transparent group-hover:bg-rule-strong group-focus-visible:w-0.5 group-focus-visible:bg-signal/70",
        )}
      />
    </div>
  );
}

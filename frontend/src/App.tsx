import { useState, useEffect, useRef } from "react";
import { Compass, FolderPlus, KeyRound, Plus, Settings, Trash2, Upload } from "lucide-react";
import { AppBar } from "@/components/ui/app-bar";
import { DownloadButton } from "@/components/ui/download-button";
import { ProjectSettingsModal } from "@/components/ui/project-settings-modal";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ProjectWorkspace } from "@/components/ui/project-workspace";
import { ModalShell } from "@/components/ui/modal-shell";
import { MapKeySettings } from "@/components/ui/map-key-settings";
import { LayoutToggle, ProjectList, useProjectsLayout } from "@/components/ui/project-list";
import { ImportResultDialog, ProjectDropZone, type ImportOutcome } from "@/components/ui/project-import";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { UpdateCard } from "@/components/ui/update-card";
import { WhatsNewDialog } from "@/components/ui/whats-new-dialog";
import { sendDelete, usePendingHidden, useUndoableDelete } from "@/hooks/use-undoable-delete";
import {
  createExampleProject,
  createLocalProject,
  exportProjectAsFile,
  getLocalProjects,
  importFailureMessage,
  importProjectFile,
  isProjectExportName,
  type LocalProject,
} from "@/lib/local-db";
import { DELETE_RANK, deleteKey } from "@/lib/pending-deletes";

/** "landing" is the projects page with nothing in it yet; "create" opens the new-project dialog over it. */
type View = "landing" | "projects" | "create" | "workspace";

/**
 * The app: the projects page and a project's workspace. Projects live in the
 * local SQLite database behind the FastAPI backend. The toasts (undo, export,
 * import) outlive moving between the projects page and a project.
 */
export default function App() {
  return (
    <ToastProvider>
      <AppBody />
      {/* Desktop app only: both render nothing in a browser. */}
      <UpdateCard />
      <WhatsNewDialog />
    </ToastProvider>
  );
}

function AppBody() {
  const [view, setView] = useState<View>("landing");
  const [loaded, setLoaded] = useState(false);
  const [localProjects, setLocalProjects] = useState<LocalProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [activeProjectName, setActiveProjectName] = useState<string | null>(null);
  const [layout, setLayout] = useProjectsLayout();
  const [settingsProject, setSettingsProject] = useState<LocalProject | null>(null);
  const [deleteProject, setDeleteProject] = useState<LocalProject | null>(null);
  const [mapKeyOpen, setMapKeyOpen] = useState(false);
  const [importOutcome, setImportOutcome] = useState<ImportOutcome | null>(null);
  const [openingExample, setOpeningExample] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const removeLater = useUndoableDelete();
  const hidden = usePendingHidden();

  // Create form state
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");

  // Load projects on mount
  useEffect(() => {
    loadProjects();
  }, []);

  const loadProjects = async () => {
    try {
      const projects = await getLocalProjects();
      setLocalProjects(projects);
      setView((current) => (current === "workspace" ? current : projects.length > 0 ? "projects" : "landing"));
    } finally {
      setLoaded(true);
    }
  };

  const closeCreate = () => {
    if (creating) return;
    setCreateError("");
    setView(localProjects.length > 0 ? "projects" : "landing");
  };

  const handleCreate = async () => {
    if (!newName.trim() || creating) return;
    setCreating(true);
    setCreateError("");
    try {
      await createLocalProject(newName.trim(), newDesc.trim());
      setNewName("");
      setNewDesc("");
      await loadProjects();
    } catch (err: unknown) {
      setCreateError(err instanceof Error && err.message ? err.message : "Could not create the project.");
    } finally {
      setCreating(false);
    }
  };

  /** Hidden at once; the project and everything in it go when the undo window closes. */
  const handleDelete = (project: LocalProject) => {
    removeLater({
      key: deleteKey.project(project.id),
      name: project.name,
      hides: [deleteKey.project(project.id)],
      rank: DELETE_RANK.project,
      send: (options) => sendDelete(`/api/local-projects/${project.id}`, options),
      onDone: () => setLocalProjects((prev) => prev.filter((p) => p.id !== project.id)),
    });
  };

  const handleExport = async (project: LocalProject) => {
    try {
      await exportProjectAsFile(project.id, project.name);
    } catch (err) {
      toast.show({
        tone: "error",
        message: `Could not export ${project.name}`,
        detail: err instanceof Error && err.message ? err.message : undefined,
      });
      throw err; // the button shows no tick
    }
  };

  const openProject = (id: string, name: string) => {
    setActiveProjectId(id);
    setActiveProjectName(name);
    setView("workspace");
  };

  const handleSelectProject = (id: string) => {
    const project = localProjects.find((p) => p.id === id);
    openProject(id, project?.name ?? "Project");
  };

  /* ── Import: the button's file picker, or a file dropped on the page ── */
  const importFile = async (file: File) => {
    if (!isProjectExportName(file.name)) {
      setImportOutcome({
        kind: "failed",
        fileName: file.name,
        message: `${file.name} is not a project export. Choose a .emproj.json file saved with Export project.`,
      });
      return;
    }
    setImportOutcome({ kind: "importing", fileName: file.name });
    try {
      const result = await importProjectFile(file);
      setImportOutcome({ kind: "done", fileName: file.name, result });
      await loadProjects();
    } catch (err) {
      setImportOutcome({ kind: "failed", fileName: file.name, message: importFailureMessage(err, file.name) });
    }
  };

  /* ── The example project: made on the server, opened at once; its runs finish in the workspace ── */
  const openExample = async () => {
    if (openingExample) return;
    setOpeningExample(true);
    try {
      const example = await createExampleProject();
      await loadProjects();
      openProject(example.id, example.name);
      toast.show({
        tone: "success",
        message: `Opened ${example.name}`,
        detail: "Its runs are computing. Each appears under Runs as it finishes.",
      });
    } catch (err) {
      toast.show({
        tone: "error",
        message: "Could not make the example project",
        detail: err instanceof Error && err.message ? err.message : undefined,
      });
    } finally {
      setOpeningExample(false);
    }
  };

  /* ── Workspace — the last view. `onSelectFile` has nothing to open: only a
   * bathymetry file routes to it, and no UI creates one. ── */
  if (view === "workspace") {
    if (activeProjectId && activeProjectName) {
      return (
        <ProjectWorkspace
          projectId={activeProjectId}
          projectName={activeProjectName}
          onGoToProjects={() => {
            setActiveProjectId(null);
            setActiveProjectName(null);
            setView("projects");
            void loadProjects();
          }}
          onSelectFile={() => { /* no dedicated editor for this category */ }}
        />
      );
    }
    /* No project selected — fall back to the list. */
    return (
      <div className="flex h-[100dvh] items-center justify-center bg-abyss">
        <button
          type="button"
          onClick={() => setView("projects")}
          className="ui-btn ui-btn-secondary"
          data-tip="Return to the list of your projects"
        >
          Back to projects
        </button>
      </div>
    );
  }

  /* ── Projects page (also the landing page when there are none yet) ── */
  const visibleProjects = hidden.size
    ? localProjects.filter((p) => !hidden.has(deleteKey.project(p.id)))
    : localProjects;
  const empty = visibleProjects.length === 0;

  const importButton = (
    <button
      type="button"
      onClick={() => importInput.current?.click()}
      className="ui-btn ui-btn-secondary"
      data-tip="Add a project from a .emproj.json file someone exported. You can also drop the file on this page."
    >
      <Upload className="h-4 w-4" aria-hidden="true" />
      Import project…
    </button>
  );

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-abyss text-ink">
      <AppBar
        crumbs={[{ label: "Projects" }]}
        actions={
          <>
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
          </>
        }
      />

      <ProjectDropZone onFile={(file) => void importFile(file)} disabled={importOutcome?.kind === "importing"} className="flex min-h-0 flex-1 flex-col">
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1200px] px-6 py-6">
            {/* Page header */}
            <div className="flex min-w-0 items-center gap-3">
              <h1 className="ui-title" title="Projects">Projects</h1>
              {!empty && (
                <span
                  className="ui-chip ui-num"
                  title={`Projects: ${visibleProjects.length}`}
                  data-tip="How many personal projects are saved on this computer"
                >
                  {visibleProjects.length}
                </span>
              )}
              <div className="ml-auto flex shrink-0 items-center gap-2">
                {!empty && <LayoutToggle value={layout} onChange={setLayout} />}
                {!empty && (
                  <>
                    <button
                      type="button"
                      onClick={() => void openExample()}
                      disabled={openingExample}
                      className="ui-btn ui-btn-ghost"
                      data-tip="Open a ready-made North Sea study with cables, a route and finished runs, to see what the app can do"
                    >
                      <Compass className="h-4 w-4" aria-hidden="true" />
                      {openingExample ? "Opening…" : "Example project"}
                    </button>
                    {importButton}
                    <button
                      type="button"
                      onClick={() => setView("create")}
                      className="ui-btn ui-btn-primary"
                      data-tip="Start an empty project to hold your own cable models, sweeps and runs"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      New project
                    </button>
                  </>
                )}
              </div>
            </div>
            <p className="ui-help mt-1">Personal projects are saved on this computer.</p>

            <div className="mt-5">
              {!loaded ? (
                <div className="ui-card flex flex-col divide-y divide-rule" role="status" aria-label="Loading projects">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="flex items-center gap-3 px-3 py-2.5">
                      <div className="h-8 w-8 animate-pulse rounded-md bg-raised" />
                      <div className="h-3 w-48 animate-pulse rounded bg-raised" />
                    </div>
                  ))}
                </div>
              ) : empty ? (
                <section className="ui-card flex flex-col items-center px-6 py-12 text-center" aria-labelledby="no-projects-heading">
                  <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-raised text-ink-2" aria-hidden="true">
                    <FolderPlus className="h-5 w-5" />
                  </span>
                  <h2 id="no-projects-heading" className="ui-heading mt-3" title="No projects yet">
                    No projects yet
                  </h2>
                  <p className="ui-help mt-1 max-w-[48ch]">
                    A project holds your cable and WMM models, parameter sweeps and analysis runs. New here? The
                    example project is a North Sea study with every kind of model and its runs, ready to explore.
                  </p>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setView("create")}
                      className="ui-btn ui-btn-primary"
                      data-tip="Start an empty project to hold your own cable models, sweeps and runs"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      New project
                    </button>
                    <button
                      type="button"
                      onClick={() => void openExample()}
                      disabled={openingExample}
                      className="ui-btn ui-btn-secondary"
                      data-tip="Open a ready-made North Sea study with cables, a route and finished runs, to see what the app can do"
                    >
                      <Compass className="h-4 w-4" aria-hidden="true" />
                      {openingExample ? "Opening…" : "Open the example project"}
                    </button>
                    {importButton}
                  </div>
                  <p className="ui-help mt-3">Or drop a .emproj.json file here to import it.</p>
                </section>
              ) : (
                <ProjectList
                  layout={layout}
                  items={visibleProjects.map((p) => ({
                    id: p.id,
                    name: p.name,
                    description: p.description,
                    updatedAt: p.updated_at,
                  }))}
                  onOpen={(item) => handleSelectProject(item.id)}
                  renderActions={(item) => {
                    const project = localProjects.find((p) => p.id === item.id);
                    if (!project) return null;
                    return (
                      <>
                        <button
                          type="button"
                          onClick={() => setSettingsProject(project)}
                          className="ui-icon-btn"
                          aria-label={`Settings for ${project.name}`}
                          title="Settings"
                          data-tip="Rename this project or change its description"
                        >
                          <Settings className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <DownloadButton
                          onClick={() => handleExport(project)}
                          label={`Export ${project.name}…`}
                          tip="Save this project to one .emproj.json file, to share it or keep a copy. Import it again from this page."
                        />
                        <button
                          type="button"
                          onClick={() => setDeleteProject(project)}
                          className="ui-icon-btn hover:text-alert"
                          aria-label={`Delete ${project.name}`}
                          title="Delete"
                          data-tip="Delete this project and everything in it. You confirm first, and Undo appears for a few seconds."
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </>
                    );
                  }}
                />
              )}
            </div>
          </div>
        </main>
      </ProjectDropZone>

      <input
        ref={importInput}
        type="file"
        accept=".json,.emproj.json,application/json"
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ""; // picking the same file again still fires
          if (file) void importFile(file);
        }}
      />

      <ImportResultDialog
        outcome={importOutcome}
        onClose={() => setImportOutcome(null)}
        onOpenProject={(id, name) => {
          setImportOutcome(null);
          openProject(id, name);
        }}
      />

      {/* New project */}
      <ModalShell
        open={view === "create"}
        onClose={closeCreate}
        size="md"
        title="New project"
        description="Saved on this computer. You can rename it later."
        onSubmit={(e) => {
          e.preventDefault();
          void handleCreate();
        }}
        footer={
          <>
            <button
              type="button"
              className="ui-btn ui-btn-ghost"
              onClick={closeCreate}
              data-tip="Close without making a project"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="ui-btn ui-btn-primary"
              disabled={creating || !newName.trim()}
              data-tip="Make the project and open it. It needs a name first."
            >
              {creating ? "Creating…" : "Create project"}
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <label className="ui-field" htmlFor="new-project-name">
            <span className="ui-label">Name</span>
            <input
              id="new-project-name"
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="For example, North Sea cable study"
              className="ui-input"
              autoComplete="off"
              autoFocus
            />
          </label>
          <label className="ui-field" htmlFor="new-project-description">
            <span className="ui-label">Description (optional)</span>
            <textarea
              id="new-project-description"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="What is this project for?"
              rows={3}
              className="ui-input h-auto resize-none py-2"
            />
          </label>
          {createError && (
            <p role="alert" className="text-meta text-alert">
              {createError}
            </p>
          )}
        </div>
      </ModalShell>

      {/* Settings modal */}
      <ProjectSettingsModal
        open={!!settingsProject}
        onClose={() => setSettingsProject(null)}
        localProject={settingsProject ?? undefined}
        onSaved={loadProjects}
      />

      {/* Delete confirmation; the delete itself can still be undone from its toast. */}
      <ConfirmDialog
        open={!!deleteProject}
        onClose={() => setDeleteProject(null)}
        mode="destructive"
        name={deleteProject?.name ?? ""}
        itemType="project"
        undoable
        onConfirm={() => {
          if (deleteProject) {
            handleDelete(deleteProject);
            setDeleteProject(null);
          }
        }}
      />

      <MapKeySettings open={mapKeyOpen} onClose={() => setMapKeyOpen(false)} />
    </div>
  );
}

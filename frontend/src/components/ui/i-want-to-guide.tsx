import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { BookOpen, Compass, Crosshair, Search, X } from "lucide-react";
import { ModalShell } from "@/components/ui/modal-shell";
import { TASKS, searchTasks, taskAvailable, taskById, tasksByGroup, type WantTask } from "@/lib/i-want-to";
import { openManual } from "@/lib/help-events";
import { useProjectMode } from "@/lib/project-mode";
import { cn } from "@/lib/utils";

/** Whether the part of the screen a step points at is showing. */
function isShowing(anchor: string | undefined): boolean {
  if (!anchor) return false;
  const el = document.querySelector<HTMLElement>(`[data-tour="${anchor}"]`);
  return !!el && el.getClientRects().length > 0;
}

/** Small "Advanced" tag for a task or a step that needs Advanced. */
function AdvancedChip({ tip }: { tip: string }) {
  return (
    <span className="ui-chip" data-tip={tip}>
      Advanced
    </span>
  );
}

/**
 * "I want to…": the jobs a user comes to do, found by browsing the groups or
 * by describing the job in the search box. The chosen job shows as complete
 * numbered steps. A step that points at something on screen has "Show me",
 * which closes the dialog and lights that part up; the dialog opens again on
 * the same job afterwards.
 */
export function IWantToGuide({
  open,
  onClose,
  initial,
  onShowMe,
  onTour,
}: {
  open: boolean;
  onClose: () => void;
  /** The task to open on. */
  initial?: string;
  /** Light up a step's part of the screen. */
  onShowMe: (task: WantTask, stepIndex: number) => void;
  onTour: () => void;
}) {
  const { advanced, setMode } = useProjectMode();
  const [query, setQuery] = useState("");
  const [currentId, setCurrentId] = useState(initial ?? TASKS[0].id);
  const listRef = useRef<HTMLDivElement>(null);
  const stepsRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (open && initial) setCurrentId(initial);
  }, [open, initial]);

  const searching = query.trim().length > 0;
  const found = useMemo(() => searchTasks(query), [query]);
  const groups = useMemo(() => (searching ? [] : tasksByGroup()), [searching]);
  /* The job on show: the chosen one while it is listed, else the best match. */
  const current = searching
    ? (found.find((t) => t.id === currentId) ?? found[0])
    : (taskById(currentId) ?? TASKS[0]);

  function choose(id: string) {
    setCurrentId(id);
    stepsRef.current?.scrollTo({ top: 0 });
  }

  function options(): HTMLButtonElement[] {
    return [...(listRef.current?.querySelectorAll<HTMLButtonElement>("[data-task-option]") ?? [])];
  }

  /* Arrow keys move through the list; Enter (or a click) shows the task. */
  function onListKey(e: KeyboardEvent<HTMLDivElement>) {
    const all = options();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (e.key === "ArrowDown") next = Math.min(at + 1, all.length - 1);
    else if (e.key === "ArrowUp") {
      if (at <= 0) {
        e.preventDefault();
        document.getElementById("i-want-to-search")?.focus();
        return;
      }
      next = at - 1;
    } else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = all.length - 1;
    else return;
    e.preventDefault();
    all[next]?.focus();
  }

  function onSearchKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      options()[0]?.focus();
    } else if (e.key === "Enter" && found[0]) {
      e.preventDefault();
      choose(found[0].id);
    }
  }

  const option = (task: WantTask) => (
    <button
      key={task.id}
      type="button"
      data-task-option
      aria-current={current && task.id === current.id ? "true" : undefined}
      onClick={() => choose(task.id)}
      data-tip={task.summary}
      className={cn(
        "flex w-full min-w-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-body transition-colors",
        current && task.id === current.id ? "bg-raised text-ink" : "text-ink-2 hover:bg-raised hover:text-ink",
      )}
    >
      <span className="min-w-0 flex-1">{task.want}</span>
      {task.mode === "advanced" && !advanced && <AdvancedChip tip="Needs Advanced" />}
    </button>
  );

  const needsSwitch = current ? !taskAvailable(current, advanced) : false;

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="I want to…"
      description="Choose what you want to do, or describe it, and follow the steps. Show me lights up the part of the screen a step uses when it is showing."
      size="lg"
      className="h-[min(86vh,760px)] max-w-[min(1080px,96vw)]"
      footer={
        <>
          <button
            type="button"
            className="ui-btn ui-btn-ghost"
            onClick={onTour}
            data-tip="A short walk round the screen, one part at a time"
          >
            <Compass className="h-4 w-4" aria-hidden />
            Take the tour
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-ghost"
            onClick={() => openManual(current ? current.manual : "i-want-to")}
            data-tip="The full guide to this job in the user manual, with pictures"
          >
            <BookOpen className="h-4 w-4" aria-hidden />
            Read more in the manual
          </button>
          <span className="flex-1" />
          <button type="button" className="ui-btn ui-btn-primary" onClick={onClose} data-tip="Close I want to…">
            Close
          </button>
        </>
      }
    >
      <div className="grid h-full min-h-0 grid-cols-1 gap-5 md:grid-cols-[300px_minmax(0,1fr)]">
        {/* ── The jobs ── */}
        <div className="flex min-h-0 flex-col gap-2 md:border-r md:border-rule md:pr-3">
          <div className="flex h-8 min-w-0 shrink-0 items-center gap-2 rounded-md border border-rule bg-sunken px-2.5 focus-within:border-ink-3 hover:border-rule-strong">
            <Search className="h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />
            <input
              id="i-want-to-search"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onSearchKey}
              placeholder="Describe what you want to do"
              aria-label="Describe what you want to do"
              data-tip="Type a few words, such as contour levels or bury a cable, to show only the jobs that match"
              autoFocus
              spellCheck={false}
              className="h-full min-w-0 flex-1 bg-transparent text-body text-ink outline-none placeholder:text-ink-3 focus-visible:shadow-none"
            />
            {query && (
              <button
                type="button"
                className="ui-icon-btn h-6 w-6"
                aria-label="Clear the search"
                title="Clear the search"
                data-tip="Empty the search box and list every job again"
                onClick={() => {
                  setQuery("");
                  document.getElementById("i-want-to-search")?.focus();
                }}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
          <p className="ui-help shrink-0" aria-live="polite">
            {searching ? `Matching jobs: ${found.length} of ${TASKS.length}` : `Jobs: ${TASKS.length}`}
          </p>

          <div
            ref={listRef}
            role="navigation"
            aria-label="Jobs"
            onKeyDown={onListKey}
            className="min-h-0 flex-1 overflow-y-auto pr-1"
          >
            {searching ? (
              found.length > 0 ? (
                <div className="flex flex-col gap-0.5">{found.map(option)}</div>
              ) : (
                <div className="space-y-3 px-1 py-2">
                  <p className="text-body text-ink-2">No task matches. Try other words, or browse the manual.</p>
                  <button
                    type="button"
                    className="ui-btn ui-btn-secondary ui-btn-sm"
                    onClick={() => openManual("i-want-to")}
                    data-tip="Open the user manual at its list of jobs, in its own window"
                  >
                    <BookOpen className="h-3.5 w-3.5" aria-hidden />
                    Open the manual
                  </button>
                </div>
              )
            ) : (
              groups.map((g) => (
                <section key={g.group} aria-label={g.group} className="mb-3 last:mb-0">
                  <h3 className="ui-label px-2.5 pb-1 pt-1" title={g.group}>
                    {g.group}
                  </h3>
                  <div className="flex flex-col gap-0.5">{g.tasks.map(option)}</div>
                </section>
              ))
            )}
          </div>
        </div>

        {/* ── The chosen job ── */}
        {current ? (
          <section
            ref={stepsRef}
            aria-labelledby="i-want-to-title"
            className="min-h-0 min-w-0 space-y-4 overflow-y-auto pr-1"
          >
            <div className="space-y-1">
              <p className="ui-help">I want to…</p>
              <div className="flex min-w-0 items-start gap-2">
                <h3 id="i-want-to-title" className="min-w-0 flex-1 text-title font-medium text-ink">
                  {current.want}
                </h3>
                {current.mode === "advanced" && (
                  <AdvancedChip tip="This job uses tools shown in Advanced mode" />
                )}
              </div>
              <p className="text-body text-ink-2">{current.summary}</p>
            </div>

            {needsSwitch && (
              <div className="flex min-w-0 flex-wrap items-center gap-3 rounded-md border border-rule bg-sunken px-3 py-2.5">
                <p className="min-w-0 flex-1 text-body text-ink">
                  This needs Advanced.
                  {!setMode && " Switch with the Basic | Advanced switch in the project's top bar."}
                </p>
                {setMode && (
                  <button
                    type="button"
                    className="ui-btn ui-btn-secondary ui-btn-sm"
                    onClick={() => setMode("advanced")}
                    data-tip="Show every option and tool in this project. Nothing in the project changes."
                  >
                    Switch to Advanced
                  </button>
                )}
              </div>
            )}

            <ol className="space-y-2.5">
              {current.steps.map((step, i) => {
                const showing = isShowing(step.anchor);
                return (
                  <li key={i} className="flex min-w-0 items-start gap-3">
                    <span
                      aria-hidden
                      className="ui-num mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-rule-strong text-meta text-ink-2"
                    >
                      {i + 1}
                    </span>
                    <p className="min-w-0 flex-1 text-body leading-relaxed text-ink">
                      {step.text}
                      {step.advanced && !advanced && (
                        <>
                          {" "}
                          <AdvancedChip tip="This step uses something shown in Advanced mode" />
                        </>
                      )}
                    </p>
                    {showing && (
                      <button
                        type="button"
                        className="ui-btn ui-btn-ghost ui-btn-sm shrink-0"
                        onClick={() => onShowMe(current, i)}
                        data-tip="Close this dialog and light up this part of the screen"
                      >
                        <Crosshair className="h-3.5 w-3.5" aria-hidden />
                        Show me
                      </button>
                    )}
                  </li>
                );
              })}
            </ol>

            <div className="rounded-md border border-rule bg-sunken px-3 py-2.5">
              <p className="ui-label">What you get</p>
              <p className="text-body text-ink-2">{current.outcome}</p>
            </div>

            {current.related && current.related.length > 0 && (
              <div className="space-y-1.5">
                <p className="ui-label">Related</p>
                <div className="flex flex-wrap gap-1.5">
                  {current.related.map((id) => {
                    const other = taskById(id);
                    if (!other) return null;
                    return (
                      <button
                        key={id}
                        type="button"
                        className="ui-btn ui-btn-ghost ui-btn-sm"
                        onClick={() => {
                          setQuery("");
                          choose(id);
                        }}
                        data-tip={other.summary}
                      >
                        {other.want}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        ) : (
          <section className="min-w-0" aria-label="No job chosen">
            <p className="text-body text-ink-2">Type other words in the search box, or clear it to see every job.</p>
          </section>
        )}
      </div>
    </ModalShell>
  );
}

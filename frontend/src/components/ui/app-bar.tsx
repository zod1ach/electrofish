import { useEffect, useMemo, useState, type ReactNode } from "react";
import { BookOpen, BookText, CircleHelp, Compass, ListChecks, Settings2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Breadcrumbs, type BreadcrumbItem } from "@/components/ui/breadcrumbs";
import { Menu } from "@/components/ui/menu";
import { GlossaryDialog } from "@/components/ui/glossary-dialog";
import { PreferencesDialog } from "@/components/ui/preferences-dialog";
import { GuidedTour } from "@/components/ui/guided-tour";
import { IWantToGuide } from "@/components/ui/i-want-to-guide";
import { useUpdateMenuItems } from "@/components/ui/update-menu";
import { markWelcomed, onHelp, openManual } from "@/lib/help-events";
import { TOUR_STEPS, tourStepsFor, type TourStep } from "@/lib/tour";
import { useAdvanced } from "@/lib/project-mode";

/**
 * The app's top bar and brand mark ("bench instrument" shell).
 *
 *   ▣ ElectroFISH │ Projects / North Sea Cable Study     ? ⊞ │ [actions]
 *
 * One component so the projects page and the workspace share the exact same
 * bar: h-12, panel surface, bottom rule, breadcrumb that truncates (with a
 * tooltip) before anything else gives way. Every page gets the Help menu
 * ("I want to…", the tour, the user manual and the glossary) and the
 * preferences. The bar hosts the tour and the guide, so any screen can open
 * them through `lib/help-events.openHelp`.
 */

/** The brand mark: a cable cross-section with one field line. Lime is allowed here. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 20 20"
      className={cn("h-5 w-5 shrink-0", className)}
      aria-hidden="true"
      focusable="false"
    >
      <rect width="20" height="20" rx="5" className="fill-signal" />
      <circle cx="10" cy="10" r="4.6" fill="none" strokeWidth="1.5" className="stroke-signal-ink" />
      <circle cx="10" cy="10" r="1.9" className="fill-signal-ink" />
      <path
        d="M3.6 6.2a7.6 7.6 0 0 1 12.8 0"
        fill="none"
        strokeWidth="1.5"
        strokeLinecap="round"
        className="stroke-signal-ink"
        opacity="0.5"
      />
    </svg>
  );
}

/** The modifier key of the shortcuts, as a key cap: Ctrl, or ⌘ on a Mac. */
const SHORTCUT_MOD =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl";

interface AppBarProps {
  crumbs: BreadcrumbItem[];
  /** Right-aligned controls: icon buttons (with `aria-label` + `title`). */
  actions?: ReactNode;
  className?: string;
}

export function AppBar({ crumbs, actions, className }: AppBarProps) {
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [unitsOpen, setUnitsOpen] = useState(false);
  /* Desktop app only: Check for updates and What's new. */
  const updateItems = useUpdateMenuItems();
  const [tourOpen, setTourOpen] = useState(false);
  /* The tour follows the project's mode: basic leaves out batches, the summary and the report. */
  const advanced = useAdvanced();
  const tourSteps = useMemo(() => tourStepsFor(TOUR_STEPS, advanced), [advanced]);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideAt, setGuideAt] = useState<string | undefined>(undefined);
  /** A step lit up from "I want to…" ("Show me"); the dialog reopens when it closes. */
  const [showMe, setShowMe] = useState<TourStep | null>(null);

  useEffect(
    () =>
      onHelp((topic) => {
        if (topic === "tour") startTour();
        else if (topic === "i-want-to" || topic === "workflows") openGuide();
        else if (topic === "glossary") setGlossaryOpen(true);
        else openManual();
      }),
    [],
  );

  /* Ctrl / (⌘ / on a Mac) opens "I want to…" from anywhere, unless another dialog is open. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      openGuide();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function openGuide() {
    markWelcomed();
    setGuideOpen(true);
  }

  function startTour() {
    markWelcomed();
    setGuideOpen(false);
    setTourOpen(true);
  }
  return (
    <header
      className={cn(
        "flex h-12 shrink-0 items-center gap-3 border-b border-rule bg-panel px-4",
        className,
      )}
    >
      <div className="flex shrink-0 items-center gap-2">
        <BrandMark />
        <span
          className="text-heading text-ink whitespace-nowrap"
          title="ElectroFISH"
          data-tip="Electromagnetic field investigation of submarine high voltage cables."
        >
          ElectroFISH
        </span>
      </div>
      <span className="h-4 w-px shrink-0 bg-rule" aria-hidden="true" />
      <Breadcrumbs items={crumbs} className="min-w-0 flex-1" />
      <div className="flex shrink-0 items-center gap-1">
        <Menu
          label="Help"
          icon={CircleHelp}
          iconOnly
          className="h-8 w-8"
          dataTour="help"
          tip="I want to…, the tour, the user manual and the glossary"
          items={[
            {
              label: "I want to…",
              icon: ListChecks,
              onSelect: openGuide,
              tip: "Say what you want to do and get the steps for it",
              keys: `${SHORTCUT_MOD} /`,
            },
            {
              label: "Take the tour",
              icon: Compass,
              onSelect: startTour,
              tip: "A short walk round the screen, one part at a time",
            },
            {
              label: "User manual",
              icon: BookText,
              onSelect: () => openManual(),
              tip: "Everything the app does, with pictures, in its own window",
            },
            {
              label: "Glossary",
              icon: BookOpen,
              onSelect: () => setGlossaryOpen(true),
              tip: "The terms and quantities used in the plots, results and forms, with their units",
            },
            ...updateItems,
          ]}
        />
        <button
          type="button"
          onClick={() => setUnitsOpen(true)}
          className="ui-icon-btn h-8 w-8"
          aria-label="Preferences"
          title="Preferences"
          data-tip="Units for field values, and whether hover help appears"
          data-tour="preferences"
        >
          <Settings2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {actions && (
        <>
          <span className="h-4 w-px shrink-0 bg-rule" aria-hidden="true" />
          <div className="flex shrink-0 items-center gap-1">{actions}</div>
        </>
      )}
      <GlossaryDialog open={glossaryOpen} onClose={() => setGlossaryOpen(false)} />
      <PreferencesDialog open={unitsOpen} onClose={() => setUnitsOpen(false)} />
      <GuidedTour open={tourOpen} steps={tourSteps} onClose={() => setTourOpen(false)} />
      <IWantToGuide
        open={guideOpen}
        initial={guideAt}
        onClose={() => setGuideOpen(false)}
        onTour={startTour}
        onShowMe={(task, i) => {
          setGuideAt(task.id);
          setGuideOpen(false);
          setShowMe({ anchor: task.steps[i].anchor, title: `${task.want}: step ${i + 1}`, body: task.steps[i].text });
        }}
      />
      <GuidedTour
        open={showMe !== null}
        steps={showMe ? [showMe] : []}
        finishLabel="Back to the guide"
        onClose={() => {
          setShowMe(null);
          setGuideOpen(true);
        }}
      />
    </header>
  );
}

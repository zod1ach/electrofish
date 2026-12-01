import { useLayoutEffect, useRef, useState } from "react";
import { Compass, ListChecks, X } from "lucide-react";
import { hasBeenWelcomed, markWelcomed, openHelp } from "@/lib/help-events";
import { setCornerHeight } from "@/lib/corner-stack";

/**
 * The first time a project opens on this computer: a small card in the
 * corner offering the tour and "I want to…". Either choice, or Not now,
 * puts it away for good; both stay in the Help menu.
 */
export function WelcomeCard() {
  const [shown, setShown] = useState(() => !hasBeenWelcomed());
  const card = useRef<HTMLElement>(null);
  // Reported so the update card can sit above this one.
  useLayoutEffect(() => {
    const el = card.current;
    if (!shown || !el) return;
    const report = () => setCornerHeight("welcome", el.offsetHeight);
    report();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(report);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      setCornerHeight("welcome", 0);
    };
  }, [shown]);
  if (!shown) return null;
  const dismiss = () => {
    markWelcomed();
    setShown(false);
  };
  return (
    <aside
      ref={card}
      aria-labelledby="welcome-title"
      className="ui-card fixed bottom-4 right-4 z-[60] w-[340px] max-w-[calc(100vw-2rem)] p-4 shadow-xl shadow-black/50"
    >
      <div className="flex items-start gap-2">
        <h2 id="welcome-title" className="min-w-0 flex-1 text-heading font-medium text-ink">
          New to ElectroFISH?
        </h2>
        <button type="button" className="ui-icon-btn -mr-1 -mt-1 h-7 w-7" aria-label="Not now" data-tip="Put this away. The tour and the guide stay in the Help menu." onClick={dismiss}>
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <p className="mt-1 text-body text-ink-2">
        The tour shows where everything is in two minutes. I want to… gives the steps for whatever you want to do.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="ui-btn ui-btn-primary ui-btn-sm"
          onClick={() => {
            dismiss();
            openHelp("tour");
          }}
          data-tip="A short walk round the screen, one part at a time"
        >
          <Compass className="h-3.5 w-3.5" aria-hidden />
          Take the tour
        </button>
        <button
          type="button"
          className="ui-btn ui-btn-secondary ui-btn-sm"
          onClick={() => {
            dismiss();
            openHelp("i-want-to");
          }}
          data-tip="Say what you want to do and get the steps for it"
        >
          <ListChecks className="h-3.5 w-3.5" aria-hidden />
          I want to…
        </button>
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={dismiss}>
          Not now
        </button>
      </div>
    </aside>
  );
}

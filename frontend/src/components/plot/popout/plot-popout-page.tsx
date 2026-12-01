/**
 * The pop-out window's page.
 *
 * `main.tsx` lazy-loads this instead of `App` when the URL carries
 * `?popout=<id>`: no app shell, no API calls. The payload comes from this
 * window's session storage, the opener's registry or the broadcast channel
 * (`lib/plot-popout.ts`), and is then kept in session storage so a reload of
 * this window keeps working after the opener has gone.
 */

import { useEffect, useState } from "react";
import { ArrowLeft, Loader2, SquareArrowOutUpRight } from "lucide-react";
import {
  loadPopoutPayload,
  popoutDocumentTitle,
  poppedOutInPlace,
  rememberPopoutPayload,
  type PlotPopoutPayload,
} from "@/lib/plot-popout";
import { PlotPopoutView } from "./plot-popout-view";

type State =
  | { status: "loading" }
  | { status: "ready"; payload: PlotPopoutPayload }
  | { status: "missing" };

export default function PlotPopoutPage({ id }: { id: string }) {
  const [state, setState] = useState<State>({ status: "loading" });
  /* This browser opened the pop-out in the app's own tab: offer the way back. */
  const [inPlace] = useState(() => poppedOutInPlace(id));

  useEffect(() => {
    let cancelled = false;
    void loadPopoutPayload(id).then((payload) => {
      if (cancelled) return;
      if (payload) {
        rememberPopoutPayload(id, payload);
        document.title = popoutDocumentTitle(payload);
        setState({ status: "ready", payload });
      } else {
        document.title = "Plot — ElectroFISH";
        setState({ status: "missing" });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [id]);

  return (
    <div className="fixed inset-0 flex flex-col bg-abyss">
      {inPlace && (
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-rule bg-panel px-3">
          <button
            type="button"
            className="ui-btn ui-btn-ghost h-7 gap-1.5 px-2 text-label"
            data-tip="This plot opened in the app's own tab. Go back to the app where you left it."
            onClick={() => window.history.back()}
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to the app
          </button>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {state.status === "ready" && <PlotPopoutView payload={state.payload} />}

        {state.status === "loading" && (
          <div className="flex h-full items-center justify-center gap-2 text-body text-ink-2">
            <Loader2 className="h-4 w-4 animate-spin text-ink-3" />
            Loading the plot…
          </div>
        )}

        {state.status === "missing" && (
          <div className="flex h-full items-center justify-center p-6">
            <div className="ui-card flex max-w-sm flex-col items-center gap-3 px-6 py-8 text-center">
              <SquareArrowOutUpRight className="h-5 w-5 text-ink-3" />
              <p className="text-heading text-ink">This window lost its plot.</p>
              <p className="ui-help max-w-[40ch]">
                {inPlace ? "Go back to the app and pop the plot out again." : "Close it and pop the plot out again."}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

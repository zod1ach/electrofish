import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
// Bundled fonts — no network needed, so the app looks identical on an offline
// demo laptop. Plex Sans for the interface, Plex Mono for numbers, units and readouts.
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./index.css";
import { popoutIdFrom } from "./lib/plot-popout";
import { TooltipLayer } from "./components/ui/tooltip-layer";

/*
 * A popped-out plot window (`?popout=<id>`) gets its own
 * small page instead of the app: no shell, no API calls. Both entry points are
 * lazy so a pop-out never evaluates the app's modules.
 */
const popoutId = popoutIdFrom(window.location.search);

// `lazy` only fetches a module when it first renders, so exactly one loads.
const PlotPopoutPage = lazy(() => import("./components/plot/popout/plot-popout-page"));
const App = lazy(() => import("./App"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense fallback={null}>{popoutId ? <PlotPopoutPage id={popoutId} /> : <App />}</Suspense>
    <TooltipLayer />
  </StrictMode>,
);

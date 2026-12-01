/**
 * `window.emDesktop`: the bridge the desktop app's main window gets from
 * electron/preload.js. Absent in a browser.
 */
import type { EmDesktop } from "@/lib/updates";

declare global {
  interface Window {
    emDesktop?: EmDesktop;
  }
}

export {};

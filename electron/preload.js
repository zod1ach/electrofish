/**
 * The bridge between the main window's page and the desktop shell:
 * `window.emDesktop`, the app's version and its updates. Nothing else is
 * exposed. Every call is checked again in the main process (electron/updates.js),
 * which accepts it only from the main window's own page.
 *
 * The preload runs sandboxed, so only `contextBridge` and `ipcRenderer` are used.
 */
"use strict";

const { contextBridge, ipcRenderer } = require("electron");

const argv = (typeof process !== "undefined" && Array.isArray(process.argv)) ? process.argv : [];

// Only the main window is started with this argument; pop-outs get no bridge.
if (argv.includes("--em-main-window")) {
  const versionArg = argv.find((arg) => arg.startsWith("--em-app-version="));
  const version = versionArg ? versionArg.slice("--em-app-version=".length) : "";

  /** Listen on a channel; the page gets the payload only, never the IPC event. */
  const listen = (channel, callback) => {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  };

  contextBridge.exposeInMainWorld("emDesktop", {
    version,
    updates: {
      getState: () => ipcRenderer.invoke("em:updates:get-state"),
      check: () => ipcRenderer.invoke("em:updates:check"),
      download: () => ipcRenderer.invoke("em:updates:download"),
      cancel: () => ipcRenderer.invoke("em:updates:cancel"),
      install: () => ipcRenderer.invoke("em:updates:install"),
      skip: (v) => ipcRenderer.invoke("em:updates:skip", String(v)),
      onState: (callback) => listen("em:updates:state", callback),
      whatsNew: () => ipcRenderer.invoke("em:updates:whats-new"),
      dismissWhatsNew: () => ipcRenderer.invoke("em:updates:dismiss-whats-new"),
      onShowWhatsNew: (callback) => listen("em:updates:show-whats-new", () => callback()),
    },
  });
}

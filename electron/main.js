/**
 * Electron main process for the ElectroFISH desktop demo.
 *
 * Lifecycle:
 *   1. Take the single-instance lock — a second launch focuses the running
 *      window instead of starting a second backend (which would fail to bind
 *      and then, on quit, taskkill the first one's process tree).
 *   2. Resolve the data directory (%LOCALAPPDATA% on Windows), migrating once
 *      from the old Roaming location if there is something there to move.
 *   3. Pick a free TCP port, then spawn the bundled FastAPI backend exe on it
 *      (in dev, skip the spawn and point at an already-running uvicorn).
 *   4. Poll /api/health, racing against the child exiting. If the child dies
 *      first we fail immediately and show the tail of backend.log, rather than
 *      sitting on a 60-second timeout with nothing useful to say.
 *   5. Open the main BrowserWindow at http://127.0.0.1:<port>/.
 *   6. If the backend dies while the window is open, offer to relaunch it.
 *   7. On quit: kill the backend child process tree.
 *
 * There is no login. The only access control is an optional per-launch API
 * token, off unless the app is started with --secure-api (see
 * maybeCreateApiToken below).
 */
const { app, BrowserWindow, clipboard, dialog, Menu, session, shell } = require("electron");
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const { createUpdates } = require("./updates");

// The data folder keeps the name it has always had, so projects made by
// earlier versions are found.
const APP_NAME = "EMCalculator";

// The window's own storage (preferences, the map key) stays in its first
// folder too, whatever the app is called.
app.setPath("userData", path.join(app.getPath("appData"), "EM Calculator"));
const BACKEND_HOST = "127.0.0.1";
const BACKEND_BOOT_TIMEOUT_MS = 60_000;
const LOG_MAX_BYTES = 5 * 1024 * 1024;
const PORT_SCAN_START = parseInt(process.env.EM_BACKEND_PORT || "8000", 10);
const PORT_SCAN_ATTEMPTS = 40;

let backendProcess = null;
let mainWindow = null;
let backendPort = PORT_SCAN_START;
let apiToken = null;
let dataDir = null;
let quitting = false;
let backendReady = false;
let relaunchingBackend = false;
let manualWindow = null;
let updates = null;

/* ─────────────────────────── data directory ───────────────────────────────── */

/**
 * Where user data lives. On Windows this is Local, not Roaming: Roaming is
 * synced by some corporate profile setups, and a SQLite database with a live
 * -wal sidecar is exactly the kind of file that corrupts when a sync agent
 * copies it mid-write.
 */
function newDataDir() {
  if (process.platform === "win32") {
    const base =
      process.env.LOCALAPPDATA || path.join(app.getPath("home"), "AppData", "Local");
    return path.join(base, APP_NAME);
  }
  if (process.platform === "darwin") {
    return path.join(app.getPath("home"), "Library", "Application Support", APP_NAME);
  }
  return path.join(
    process.env.XDG_DATA_HOME || path.join(app.getPath("home"), ".local", "share"),
    APP_NAME
  );
}

/** Where builds before this one wrote. Same path off Windows, so migration no-ops. */
function legacyDataDir() {
  if (process.platform === "win32") {
    const base =
      process.env.APPDATA || path.join(app.getPath("home"), "AppData", "Roaming");
    return path.join(base, APP_NAME);
  }
  if (process.platform === "darwin") {
    return path.join(app.getPath("home"), "Library", "Application Support", APP_NAME);
  }
  return path.join(
    process.env.XDG_CONFIG_HOME || path.join(app.getPath("home"), ".config"),
    APP_NAME
  );
}

/**
 * Resolve the data dir, migrating once from the old location.
 *
 * Safety: this runs before the backend is spawned, so nothing has opened the
 * database and the -wal/-shm sidecars are consistent with the .db on disk. A
 * plain file copy of all three together is sound at this point; it would not
 * be once a connection is open (which is why the in-app backup uses SQLite's
 * online backup API instead).
 *
 * The old directory is left in place. Deleting a user's only copy of their
 * data to save a few megabytes is not a trade worth making.
 */
function resolveDataDir() {
  const target = newDataDir();
  const legacy = legacyDataDir();

  try {
    fs.mkdirSync(target, { recursive: true });
  } catch (err) {
    // Cannot create the new location at all — fall back to the old one.
    if (fs.existsSync(path.join(legacy, "local_projects.db"))) return legacy;
    throw err;
  }

  if (path.resolve(target) === path.resolve(legacy)) return target;

  const targetDb = path.join(target, "local_projects.db");
  const legacyDb = path.join(legacy, "local_projects.db");
  if (fs.existsSync(targetDb) || !fs.existsSync(legacyDb)) return target;

  try {
    fs.cpSync(legacy, target, {
      recursive: true,
      errorOnExist: false,
      force: true,
      // Not worth copying: the log gets rewritten anyway, and credentials.json
      // and .credentials-shown are leftovers of a login layer the app does not use.
      filter: (src) => {
        const name = path.basename(src);
        return (
          name !== "backend.log" &&
          name !== "backend.log.1" &&
          name !== "credentials.json" &&
          name !== ".credentials-shown"
        );
      },
    });
    fs.writeFileSync(
      path.join(target, "MIGRATED-FROM.txt"),
      `Copied from ${legacy}\non ${new Date().toISOString()}\n` +
        "The original folder was left untouched and can be deleted once you are\n" +
        "satisfied everything came across.\n"
    );
    return target;
  } catch (err) {
    console.error("Data migration failed:", err);
    // Keep reading the old location rather than silently starting empty.
    return fs.existsSync(legacyDb) ? legacy : target;
  }
}

function dbPath() {
  return path.join(dataDir, "local_projects.db");
}

function logPath() {
  return path.join(dataDir, "backend.log");
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "unknown";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(1)} ${units[i]}`;
}

function fileSize(target) {
  try {
    return fs.statSync(target).size;
  } catch {
    return null;
  }
}

/* ──────────────────────────────── logging ─────────────────────────────────── */

/** Keep backend.log from growing without bound: one rotation, one backup. */
function rotateLogIfLarge() {
  const current = logPath();
  const size = fileSize(current);
  if (size === null || size < LOG_MAX_BYTES) return;
  try {
    const backup = `${current}.1`;
    fs.rmSync(backup, { force: true });
    fs.renameSync(current, backup);
  } catch (err) {
    console.error("Log rotation failed:", err);
  }
}

/** The last `count` lines of backend.log — what a failure dialog needs. */
function tailLog(count) {
  try {
    const text = fs.readFileSync(logPath(), "utf-8");
    const lines = text.split(/\r?\n/).filter((line) => line.length > 0);
    return lines.slice(-count).join("\n");
  } catch {
    return "(backend.log is empty or unreadable)";
  }
}

/* ──────────────────────────── port + token ────────────────────────────────── */

function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen(port, BACKEND_HOST);
  });
}

/** First free port at or above PORT_SCAN_START. */
async function pickPort() {
  for (let i = 0; i < PORT_SCAN_ATTEMPTS; i += 1) {
    const candidate = PORT_SCAN_START + i;
    // eslint-disable-next-line no-await-in-loop
    if (await isPortFree(candidate)) return candidate;
  }
  throw new Error(
    `No free port found in ${PORT_SCAN_START}-${PORT_SCAN_START + PORT_SCAN_ATTEMPTS - 1}`
  );
}

function baseUrl() {
  return `http://${BACKEND_HOST}:${backendPort}`;
}

/**
 * A fresh random token per launch, when the app is started with --secure-api
 * (or EM_REQUIRE_TOKEN=1). It is handed to the backend as EM_API_TOKEN and
 * set as a cookie on the Electron session before the page loads, so same-
 * origin fetches from the SPA carry it with no frontend change and no preload
 * script (the window runs with sandbox:true and contextIsolation:true).
 *
 * Off by default: making it the default is a one-line change here once the
 * frontend's /api/* fetches are confirmed to send credentials.
 */
function maybeCreateApiToken() {
  const asked =
    process.argv.includes("--secure-api") ||
    ["1", "true", "yes", "on"].includes(
      String(process.env.EM_REQUIRE_TOKEN || "").toLowerCase()
    );
  if (!asked) return null;
  return crypto.randomBytes(24).toString("hex");
}

async function installTokenCookie() {
  if (!apiToken) return;
  await session.defaultSession.cookies.set({
    url: baseUrl(),
    name: "em_token",
    value: apiToken,
    httpOnly: false,
    sameSite: "lax",
  });
}

/** Headers for the launcher's own calls to the backend. */
function authHeaders() {
  return apiToken ? { "X-EM-Token": apiToken } : {};
}

/* ─────────────────────────────── backend process ──────────────────────────── */

function resolveBackendExe() {
  if (!app.isPackaged) return null; // dev: assume uvicorn is already running
  const exeName =
    process.platform === "win32" ? "em-calculator-backend.exe" : "em-calculator-backend";
  return path.join(process.resourcesPath, "backend", exeName);
}

function spawnBackend() {
  const exe = resolveBackendExe();
  if (!exe) return; // dev mode

  rotateLogIfLarge();

  const env = {
    ...process.env,
    EM_DATA_DIR: dataDir,
    EM_APP_VERSION: app.getVersion(),
    PORT: String(backendPort),
    PYTHONIOENCODING: "utf-8",
  };
  if (apiToken) env.EM_API_TOKEN = apiToken;

  backendProcess = spawn(exe, [], {
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const logStream = fs.createWriteStream(logPath(), { flags: "a" });
  logStream.write(
    `\n=== ${new Date().toISOString()} backend start ` +
      `(app ${app.getVersion()}, port ${backendPort}, data ${dataDir}) ===\n`
  );
  backendProcess.stdout.pipe(logStream);
  backendProcess.stderr.pipe(logStream);

  // A spawn that never starts — exe missing, quarantined by antivirus, blocked
  // by policy — emits 'error', not 'exit'. Without a listener Node rethrows it
  // as an uncaught exception and the user gets Electron's raw "A JavaScript
  // error occurred in the main process" stack trace instead of the dialog
  // below — the usual symptom when antivirus quarantines the backend.
  backendProcess.on("error", (err) => {
    try {
      logStream.write(`=== backend could not be started: ${err.message} ===\n`);
    } catch {
      /* the stream may already be closed */
    }
    backendProcess = null;
  });

  backendProcess.on("exit", (code, signal) => {
    logStream.write(`=== backend exited code=${code} signal=${signal} ===\n`);
    logStream.end();
    backendProcess = null;
    if (backendReady && !quitting && !relaunchingBackend) {
      handleBackendCrash(code, signal);
    }
  });
}

/**
 * Stop the backend. Resolves once the process has exited (or after a few
 * seconds), which matters before an update replaces its files; callers on
 * quit need not wait.
 */
function killBackend() {
  if (!backendProcess) return Promise.resolve();
  const child = backendProcess;
  backendProcess = null;
  const exited = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, 8000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
  try {
    if (process.platform === "win32") {
      // uvicorn does not exit cleanly on SIGTERM on Windows; kill the tree.
      spawn("taskkill", ["/PID", String(child.pid), "/F", "/T"], { windowsHide: true });
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    /* ignore */
  }
  return exited;
}

/**
 * Wait for /api/health, but give up the moment the child process dies.
 * Otherwise a backend that exits one second in would leave this polling for
 * the full 60 seconds and then reporting only "timeout".
 */
function waitForBackend(timeoutMs) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    let settled = false;
    const child = backendProcess;

    const onExit = (code, signal) => {
      finish(
        new Error(
          "The backend process exited before it became ready " +
            `(code=${code}, signal=${signal}).`
        )
      );
    };

    // The spawn itself failed: there is no process and none is coming, so
    // there is nothing to wait for. Say what would actually cause it.
    const onError = (err) => {
      finish(
        new Error(
          `The backend program could not be started: ${err.message}\n\n` +
            "It is usually missing or blocked — check that antivirus has not " +
            "quarantined em-calculator-backend.exe, then reinstall."
        )
      );
    };

    function finish(err) {
      if (settled) return;
      settled = true;
      if (child) {
        child.removeListener("exit", onExit);
        child.removeListener("error", onError);
      }
      if (err) reject(err);
      else resolve();
    }

    if (child) {
      child.once("exit", onExit);
      child.once("error", onError);
    }

    const retry = () => {
      if (settled) return;
      if (Date.now() > deadline) {
        finish(new Error(`The backend did not respond within ${timeoutMs / 1000}s.`));
      } else {
        setTimeout(tick, 400);
      }
    };

    const tick = () => {
      if (settled) return;
      const req = http.get(
        {
          host: BACKEND_HOST,
          port: backendPort,
          path: "/api/health",
          headers: authHeaders(),
        },
        (res) => {
          res.resume();
          if (res.statusCode === 200) finish(null);
          else retry();
        }
      );
      req.on("error", retry);
      req.setTimeout(1500, () => {
        req.destroy();
        retry();
      });
    };

    tick();
  });
}

function showFatalBackendError(err) {
  dialog.showErrorBox(
    "ElectroFISH — backend failed to start",
    `${err.message}\n\n` +
      `Last lines of ${logPath()}:\n\n` +
      `${tailLog(30)}\n\n` +
      "The app will now close."
  );
}

async function handleBackendCrash(code, signal) {
  backendReady = false;
  const choice = dialog.showMessageBoxSync(mainWindow || undefined, {
    type: "error",
    title: "ElectroFISH — backend stopped",
    message: "The calculation backend stopped unexpectedly.",
    detail:
      `Exit code ${code}${signal ? `, signal ${signal}` : ""}.\n\n` +
      "Unsaved work in the current form may be lost. Relaunching starts a\n" +
      "fresh backend against the same database.\n\n" +
      `Last lines of backend.log:\n\n${tailLog(15)}`,
    buttons: ["Relaunch backend", "Quit"],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });

  if (choice !== 0) {
    quitting = true;
    app.quit();
    return;
  }

  relaunchingBackend = true;
  try {
    backendPort = await pickPort();
    await installTokenCookie();
    spawnBackend();
    await waitForBackend(BACKEND_BOOT_TIMEOUT_MS);
    backendReady = true;
    if (mainWindow) mainWindow.loadURL(`${baseUrl()}/`);
  } catch (err) {
    showFatalBackendError(err);
    quitting = true;
    app.quit();
  } finally {
    relaunchingBackend = false;
  }
}

/* ───────────────────────── backup / restore ───────────────────────────────── */

const NOT_AVAILABLE =
  "This build of ElectroFISH does not provide that endpoint. " +
  "Update to a newer build, or copy local_projects.db out of the data folder by " +
  "hand (File -> Open Data Folder) while the app is closed.";

/** GET a URL to a file. Resolves with the status so callers can handle 404. */
function downloadTo(urlPath, destination) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: BACKEND_HOST, port: backendPort, path: urlPath, headers: authHeaders() },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve({ ok: false, status: res.statusCode });
          return;
        }
        const out = fs.createWriteStream(destination);
        res.pipe(out);
        out.on("finish", () => out.close(() => resolve({ ok: true, status: 200 })));
        out.on("error", reject);
      }
    );
    req.on("error", reject);
    req.setTimeout(120_000, () => {
      req.destroy(new Error("The backup request timed out."));
    });
  });
}

/**
 * POST a file as multipart/form-data. Hand-rolled because the main process
 * has no HTTP client dependency and this is the only upload in the app.
 */
function uploadDatabase(urlPath, sourcePath) {
  return new Promise((resolve, reject) => {
    let body;
    try {
      body = fs.readFileSync(sourcePath);
    } catch (err) {
      reject(err);
      return;
    }
    const boundary = `----EMCalculator${crypto.randomBytes(12).toString("hex")}`;
    const filename = path.basename(sourcePath).replace(/"/g, "");
    const head = Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
        "Content-Type: application/octet-stream\r\n\r\n",
      "utf-8"
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf-8");
    const payload = Buffer.concat([head, body, tail]);

    const req = http.request(
      {
        host: BACKEND_HOST,
        port: backendPort,
        path: urlPath,
        method: "POST",
        headers: {
          ...authHeaders(),
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Content-Length": payload.length,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf-8");
          let parsed = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            /* non-JSON error body */
          }
          resolve({
            ok: res.statusCode === 200,
            status: res.statusCode,
            body: parsed,
            text,
          });
        });
      }
    );
    req.on("error", reject);
    req.setTimeout(120_000, () => req.destroy(new Error("The restore request timed out.")));
    req.end(payload);
  });
}

async function backupData() {
  const result = await dialog.showSaveDialog(mainWindow || undefined, {
    title: "Back up ElectroFISH data",
    defaultPath: path.join(
      app.getPath("documents"),
      `electrofish-backup-${app.getVersion()}.db`
    ),
    filters: [{ name: "SQLite database", extensions: ["db"] }],
  });
  if (result.canceled || !result.filePath) return;

  try {
    const response = await downloadTo("/api/local-projects/backup", result.filePath);
    if (!response.ok) {
      fs.rmSync(result.filePath, { force: true });
      dialog.showMessageBox(mainWindow || undefined, {
        type: "warning",
        title: "Backup not available",
        message:
          response.status === 404
            ? "Backup is not available in this build."
            : "Backup failed.",
        detail:
          response.status === 404
            ? NOT_AVAILABLE
            : `The backend answered with HTTP ${response.status}.`,
      });
      return;
    }
    dialog.showMessageBox(mainWindow || undefined, {
      type: "info",
      title: "Backup complete",
      message: "Your data was backed up.",
      detail: `${result.filePath}\n${formatBytes(fileSize(result.filePath))}`,
    });
  } catch (err) {
    dialog.showErrorBox("Backup failed", String((err && err.message) || err));
  }
}

async function restoreData() {
  const picked = await dialog.showOpenDialog(mainWindow || undefined, {
    title: "Restore ElectroFISH data from a backup",
    properties: ["openFile"],
    filters: [{ name: "SQLite database", extensions: ["db"] }],
  });
  if (picked.canceled || picked.filePaths.length === 0) return;
  const source = picked.filePaths[0];

  const confirmed = dialog.showMessageBoxSync(mainWindow || undefined, {
    type: "warning",
    title: "Replace all current data?",
    message: "Restoring replaces everything currently in ElectroFISH.",
    detail:
      "All projects, files, batches and runs in this installation will be\n" +
      `replaced by the contents of:\n\n${source}\n\n` +
      "This cannot be undone. Back up your current data first if you are unsure.\n" +
      "ElectroFISH will restart to finish the restore.",
    buttons: ["Cancel", "Replace my data"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (confirmed !== 1) return;

  try {
    const response = await uploadDatabase("/api/local-projects/restore", source);
    if (!response.ok) {
      const detail =
        response.status === 404
          ? NOT_AVAILABLE
          : (response.body && response.body.detail) ||
            response.text ||
            `The backend answered with HTTP ${response.status}.`;
      dialog.showMessageBox(mainWindow || undefined, {
        type: "warning",
        title: response.status === 404 ? "Restore not available" : "Restore failed",
        message:
          response.status === 404
            ? "Restore is not available in this build."
            : "That backup was not accepted.",
        detail: String(detail),
      });
      return;
    }

    dialog.showMessageBoxSync(mainWindow || undefined, {
      type: "info",
      title: "Restart to finish",
      message:
        (response.body && response.body.message) ||
        "Backup accepted. ElectroFISH will restart to finish restoring it.",
      buttons: ["Restart now"],
      noLink: true,
    });
    quitting = true;
    killBackend();
    app.relaunch();
    app.exit(0);
  } catch (err) {
    dialog.showErrorBox("Restore failed", String((err && err.message) || err));
  }
}

/* ───────────────────────────── diagnostics ────────────────────────────────── */

function buildDiagnostics() {
  const legacy = legacyDataDir();
  const legacyPresent = fs.existsSync(path.join(legacy, "local_projects.db"));
  const cpu = os.cpus()[0] || {};
  return [
    "ElectroFISH — diagnostics",
    `Generated:        ${new Date().toISOString()}`,
    "",
    `App version:      ${app.getVersion()}`,
    `Electron:         ${process.versions.electron}`,
    `Chrome:           ${process.versions.chrome}`,
    `Node:             ${process.versions.node}`,
    `V8:               ${process.versions.v8}`,
    "",
    `OS:               ${os.type()} ${os.release()} (${process.platform} ${process.arch})`,
    `CPU:              ${cpu.model || "unknown"} x${os.cpus().length}`,
    `Total memory:     ${formatBytes(os.totalmem())}`,
    "",
    `Packaged:         ${app.isPackaged}`,
    `Backend port:     ${backendPort}`,
    `Backend running:  ${backendProcess ? `yes (pid ${backendProcess.pid})` : "no"}`,
    `API token:        ${apiToken ? "enabled" : "disabled"}`,
    "",
    `Data directory:   ${dataDir}`,
    `Legacy data dir:  ${legacy}${legacyPresent ? " (still present)" : ""}`,
    `Database:         ${dbPath()} (${formatBytes(fileSize(dbPath()))})`,
    `Log file:         ${logPath()} (${formatBytes(fileSize(logPath()))})`,
    "",
    "Last 50 lines of backend.log",
    "────────────────────────────",
    tailLog(50),
  ].join("\n");
}

function copyDiagnostics() {
  try {
    clipboard.writeText(buildDiagnostics());
    dialog.showMessageBox(mainWindow || undefined, {
      type: "info",
      title: "Diagnostics copied",
      message: "Diagnostics copied to the clipboard.",
      detail:
        "Paste it into your bug report or support email. It contains version " +
        "numbers, your data folder path and the tail of backend.log — no project data.",
    });
  } catch (err) {
    dialog.showErrorBox("Could not copy diagnostics", String(err));
  }
}

function showDataLocation() {
  const legacy = legacyDataDir();
  const legacyDb = path.join(legacy, "local_projects.db");
  const migrated = path.join(dataDir, "MIGRATED-FROM.txt");

  let note = "";
  if (fs.existsSync(migrated)) {
    note =
      `Migrated from ${legacy} on first launch of this version.\n` +
      "That folder was left in place and can be deleted once you are happy.";
  } else if (path.resolve(legacy) !== path.resolve(dataDir) && fs.existsSync(legacyDb)) {
    note = `An older database also exists at:\n${legacyDb}\nIt is not being used.`;
  }

  const detail = [
    `Folder:    ${dataDir}`,
    `Database:  local_projects.db (${formatBytes(fileSize(dbPath()))})`,
    `Log:       backend.log (${formatBytes(fileSize(logPath()))})`,
    note ? `\n${note}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const choice = dialog.showMessageBoxSync(mainWindow || undefined, {
    type: "info",
    title: "Data location",
    message: "ElectroFISH stores your projects here",
    detail,
    buttons: ["OK", "Open Folder"],
    defaultId: 0,
    noLink: true,
  });
  if (choice === 1) shell.openPath(dataDir);
}

/* ──────────────────────────────── menu + window ───────────────────────────── */

function buildMenu() {
  const isMac = process.platform === "darwin";
  const template = [
    ...(isMac ? [{ role: "appMenu" }] : []),
    {
      label: "File",
      submenu: [
        { label: "Back up data...", click: () => backupData() },
        { label: "Restore from backup...", click: () => restoreData() },
        { type: "separator" },
        { label: "Open Data Folder", click: () => shell.openPath(dataDir) },
        { label: "Data location...", click: () => showDataLocation() },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Help",
      submenu: [
        { label: "User manual", accelerator: "F1", click: () => openManual() },
        { type: "separator" },
        { label: "Check for updates...", click: () => updates && updates.checkFromMenu() },
        { label: "What's new in this version", click: () => updates && updates.showWhatsNew() },
        { type: "separator" },
        { label: "Copy diagnostics", click: () => copyDiagnostics() },
        { label: "Open backend log", click: () => shell.openPath(logPath()) },
        { type: "separator" },
        {
          label: "Get a free Maptiler key",
          click: () => shell.openExternal("https://www.maptiler.com/cloud/"),
        },
        {
          label: `About ElectroFISH ${app.getVersion()}`,
          click: () =>
            dialog.showMessageBox(mainWindow || undefined, {
              type: "info",
              title: "About ElectroFISH",
              message: `ElectroFISH ${app.getVersion()}`,
              detail:
                "Electromagnetic field investigation of submarine high voltage cables.\n" +
                "University of Southampton — EPE Research Group.",
            }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 720,
    backgroundColor: "#0A0E10",
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The update bridge (window.emDesktop). The preload exposes it only
      // when it finds the first argument, which only this window is given.
      preload: path.join(__dirname, "preload.js"),
      additionalArguments: ["--em-main-window", `--em-app-version=${app.getVersion()}`],
    },
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    if (updates) updates.start();
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  guardWindowOpen(mainWindow.webContents);
  // A popped-out plot window gets the same rules (a link inside it must not
  // open a third app window or navigate away from the app).
  mainWindow.webContents.on("did-create-window", (child) => {
    guardWindowOpen(child.webContents);
  });

  mainWindow.loadURL(`${baseUrl()}/`);
}

/** Same-origin URL of the app's own backend (the SPA is served from it). */
function isAppUrl(url) {
  try {
    return new URL(url).origin === new URL(baseUrl()).origin;
  } catch {
    return false;
  }
}

/**
 * Window-open policy for the main window and every pop-out it creates.
 *
 * - The app's own origin (a plot pop-out, `/?popout=<id>`): a real, resizable
 *   child window with the same sandboxed preferences as the main one.
 * - Any other http(s) link: the system browser, never inside the app.
 * - Anything else (blob:/data: downloads, about:blank): allowed.
 */
/** The user manual, served by the backend with the app, in a window of its own. */
function openManual() {
  if (!backendReady) return;
  if (manualWindow && !manualWindow.isDestroyed()) {
    if (manualWindow.isMinimized()) manualWindow.restore();
    manualWindow.focus();
    return;
  }
  manualWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 480,
    minHeight: 360,
    title: "ElectroFISH user manual",
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  guardWindowOpen(manualWindow.webContents);
  manualWindow.on("closed", () => {
    manualWindow = null;
  });
  manualWindow.loadURL(`${baseUrl()}/manual/index.html`);
}

function guardWindowOpen(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 1100,
          height: 760,
          minWidth: 480,
          minHeight: 360,
          backgroundColor: "#0A0E10",
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            // No update bridge in pop-outs (in case the preload is inherited).
            additionalArguments: [],
          },
        },
      };
    }
    if (url.startsWith("http://") || url.startsWith("https://")) {
      shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });
}

/* ──────────────────────────────── app lifecycle ───────────────────────────── */

// One instance only. Without this, a second launch spawns a second
// backend that fails to bind, and its taskkill on quit takes down the first.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    // Clear any stale HTTP cache from previous launches. A cached 404 from a
    // broken backend build would otherwise hide /images/* until the user
    // manually clears the user-data dir.
    try {
      await session.defaultSession.clearCache();
      await session.defaultSession.clearStorageData({
        storages: ["shadercache", "cachestorage"],
      });
    } catch {
      /* non-fatal */
    }

    try {
      dataDir = resolveDataDir();
    } catch (err) {
      dialog.showErrorBox(
        "ElectroFISH — cannot create its data folder",
        `${err.message}\n\nThe app will now close.`
      );
      app.quit();
      return;
    }

    apiToken = maybeCreateApiToken();
    // Before the backend starts (and creates an empty database): an existing
    // database means an existing user, who gets "What's new" after an update.
    const hadDataBefore = fs.existsSync(dbPath());
    updates = createUpdates({
      dataDir: () => dataDir,
      mainWindow: () => mainWindow,
      isAppUrl,
      hadDataBefore,
      log: (line) => fs.appendFileSync(logPath(), `${new Date().toISOString()} ${line}
`),
      backupDatabase: (destination) => downloadTo("/api/local-projects/backup", destination),
      stopBackend: async () => {
        quitting = true;
        await killBackend();
      },
      relaunch: () => {
        app.relaunch();
        app.exit(0);
      },
    });
    buildMenu();

    try {
      backendPort = app.isPackaged ? await pickPort() : PORT_SCAN_START;
      await installTokenCookie();
      spawnBackend();
      await waitForBackend(BACKEND_BOOT_TIMEOUT_MS);
    } catch (err) {
      showFatalBackendError(err);
      killBackend();
      app.quit();
      return;
    }

    backendReady = true;
    createWindow();
  });
}

app.on("window-all-closed", () => {
  quitting = true;
  killBackend();
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  quitting = true;
  killBackend();
});
app.on("will-quit", killBackend);

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0 && backendReady) createWindow();
});

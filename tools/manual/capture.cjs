/*
 * Takes the user manual's pictures: drives the built app in an offscreen
 * 1440 × 900 window, puts numbered markers on the controls each step uses, and saves
 * each picture to frontend/public/manual/img/<name>.png.
 *
 *   1. backend/.venv/Scripts/python.exe tools/manual/serve.py --fresh   (port 8003)
 *   2. node tools/manual/setup-data.mjs
 *   3. npx electron tools/manual/capture.cjs              (every picture)
 *      set SHOTS=workspace,run-builder to take only some
 *
 * The pictures are in tools/manual/shots.cjs. Each is taken with the example
 * project in the mode its shot names (Advanced unless it says Basic).
 */
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");

const BASE = process.env.MANUAL_URL || "http://127.0.0.1:8003";
const OUT = path.resolve(__dirname, "../../frontend/public/manual/img");
const ONLY = process.env.SHOTS ? new Set(process.env.SHOTS.split(",").map((s) => s.trim())) : null;
const helpers = fs.readFileSync(path.join(__dirname, "page-helpers.js"), "utf8");
const shots = require("./shots.cjs");

app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.commandLine.appendSwitch("disable-renderer-backgrounding");

/** Puts the example project in Basic or Advanced mode before a picture. */
async function setMode(mode) {
  const api = BASE + "/api/local-projects";
  const projects = await (await fetch(api + "/")).json();
  const list = Array.isArray(projects) ? projects : projects.projects || [];
  const project = list.find((p) => p.name === "Example project");
  if (!project) throw new Error("No Example project on " + BASE);
  if (project.ui_mode === mode) return;
  const res = await fetch(`${api}/${project.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ui_mode: mode }),
  });
  if (!res.ok) throw new Error(`Setting the mode failed: ${res.status}`);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  // Rendered offscreen: a window placed off the desktop cannot be captured
  // while the screen is locked, and a hidden one keeps returning its last
  // painted frame. Offscreen rendering paints every frame regardless.
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    useContentSize: true,
    show: false,
    frame: false,
    backgroundColor: "#0A0E10",
    webPreferences: {
      partition: "em-manual",
      backgroundThrottling: false,
      contextIsolation: true,
      offscreen: true,
    },
  });
  win.webContents.setFrameRate(30);
  win.webContents.on("console-message", (_e, level, message) => {
    if (level >= 3) console.log("  page error:", message.slice(0, 300));
  });

  const run = (body) =>
    win.webContents.executeJavaScript(`(async () => { ${helpers}\n const m = window.__m;\n ${body}\n })()`, true);

  const failed = [];
  for (const shot of shots) {
    if (ONLY && !ONLY.has(shot.name)) continue;
    process.stdout.write(`${shot.name} ... `);
    try {
      await setMode(shot.mode || "advanced");
      await win.loadURL(BASE + "/");
      await run(`
        ${shot.welcomed === false ? 'localStorage.removeItem("em_welcomed");' : 'localStorage.setItem("em_welcomed", "1");'}
        localStorage.removeItem("em_plot_contours");
      `);
      await win.loadURL(BASE + "/");
      await run(`await m.waitFor("css:#root *"); await m.sleep(800);`);
      if (shot.width || shot.height) win.setContentSize(shot.width || 1440, shot.height || 900);
      else win.setContentSize(1440, 900);
      await Promise.race([
        run(shot.run),
        new Promise((_, no) => setTimeout(() => no(new Error("timed out")), shot.timeout || 90000)),
      ]);
      if (shot.marks) await run(`m.mark(${JSON.stringify(shot.marks)}); await m.sleep(150);`);
      let rect = shot.cropBox;
      if (shot.crop) {
        rect = await run(`return m.rect(${JSON.stringify(shot.crop)}, ${shot.cropPad ?? 12});`);
      }
      win.webContents.invalidate();
      await new Promise((r) => setTimeout(r, 250));
      const img = await win.webContents.capturePage(rect);
      if (img.isEmpty()) throw new Error("empty capture");
      fs.writeFileSync(path.join(OUT, `${shot.name}.png`), img.toPNG());
      if (shot.after) await run(shot.after).catch(() => {});
      const size = img.getSize();
      console.log(`${size.width} × ${size.height}`);
    } catch (e) {
      failed.push(shot.name);
      console.log(`FAILED: ${String((e && e.message) || e).split("\n")[0]}`);
    }
  }
  // Leave the example project as a new user sees it.
  await setMode("basic").catch(() => {});
  console.log(failed.length ? `Failed: ${failed.join(", ")}` : "All pictures taken.");
  app.exit(failed.length ? 1 : 0);
}

app.whenReady().then(main);

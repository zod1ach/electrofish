/*
 * Fills the manual's server (tools/manual/serve.py) with the project its
 * pictures show: the example project, plus an area map, a route profile with
 * installation stretches and a sensor level, a geomagnetic route profile, and
 * a one-at-a-time batch of the DC bipole with its run.
 *
 *   node tools/manual/setup-data.mjs [http://127.0.0.1:8003]
 */

const BASE = (process.argv[2] || "http://127.0.0.1:8003") + "/api/local-projects";

async function call(path, init) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  if (!res.ok) throw new Error(`${init?.method || "GET"} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

const list = (d, key) => (Array.isArray(d) ? d : d[key] || []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForRuns(pid) {
  for (let i = 0; i < 200; i++) {
    const runs = list(await call(`/${pid}/runs`), "runs");
    const busy = runs.filter((r) => r.status === "queued" || r.status === "running");
    if (busy.length === 0) return runs;
    await sleep(2000);
  }
  throw new Error("runs did not finish");
}

async function snapshot(pid, file) {
  const raw = await call(`/${pid}/files/${file.id}/data`);
  const data = raw.file_data || raw;
  return {
    kind: "file",
    category: file.category,
    sub_type: file.sub_type ?? null,
    name: data.name || file.name,
    tag: data.tag || "",
    magnetic: data.magnetic === true,
    params: Object.fromEntries(Object.entries(data.params || {}).map(([k, v]) => [k, String(v)])),
  };
}

async function main() {
  const projects = list(await call("/"), "projects");
  let project = projects.find((p) => p.name === "Example project");
  if (!project) {
    const made = await call("/example", { method: "POST" });
    project = made.project || made;
  }
  const pid = project.id;
  await waitForRuns(pid);

  const files = list(await call(`/${pid}/files`), "files");
  const byName = (name) => {
    const f = files.find((x) => x.name === name);
    if (!f) throw new Error(`no file "${name}"`);
    return f;
  };
  const dc = byName("DC bipole");
  const grid = byName("North Sea");
  const route = byName("North Sea route");
  const dcSnap = await snapshot(pid, dc);
  const gridSnap = await snapshot(pid, grid);
  const routeSnap = await snapshot(pid, route);

  const existing = list(await call(`/${pid}/runs`), "runs").map((r) => r.name);
  const make = async (body) => {
    if (existing.includes(body.name)) return;
    await call(`/${pid}/runs`, { method: "POST", body: JSON.stringify(body) });
  };

  await make({
    name: "DC bipole: Area map 1",
    input_kind: "file",
    input_id: dc.id,
    input_label: dc.name,
    secondary_input_id: grid.id,
    analysis: "dc-area-map",
    options: { resolution: "0.1", heading_mode: "worst", heading_step: "10", bathymetry: "global", min_water_depth: 10, angle_threshold: 1 },
    input_snapshot: dcSnap,
    secondary_snapshot: gridSnap,
  });
  await make({
    name: "DC bipole: Route profile 1",
    input_kind: "file",
    input_id: dc.id,
    input_label: dc.name,
    secondary_input_id: route.id,
    analysis: "dc-route-profile",
    options: {
      step_size: 100,
      bathymetry: "global",
      angle_threshold: 1,
      eval_distance: 1,
      bearing_mode: "route",
      sensor_height: "5",
      sensor_reference: "seabed",
      summary_bin_km: 10,
      cover_segments: "0, 100, buried, 2\n100, 150, surface\n150, 200, berm, 1.5",
    },
    input_snapshot: dcSnap,
    secondary_snapshot: routeSnap,
  });
  await make({
    name: "North Sea route: Geomagnetic route profile 1",
    input_kind: "file",
    input_id: route.id,
    input_label: route.name,
    analysis: "wmm-line-profile",
    options: { n_points: 200 },
    input_snapshot: routeSnap,
  });

  // A one-at-a-time batch of the DC bipole, and its run.
  let batch = list(await call(`/${pid}/batches`), "batches").find((b) => b.name === "Bipole sensitivity");
  if (!batch) {
    const made = await call(`/${pid}/batches`, {
      method: "POST",
      body: JSON.stringify({
        name: "Bipole sensitivity",
        tag: "bipole_sensitivity",
        parent_file_id: dc.id,
        cable_model_type: "dc_bipole",
        batch_mode: "cable",
        design: "one_at_a_time",
        sensitivity_parameters: [
          { key: "r_DC", label: "Cable radius", unit: "m", mode: "percent", percent: 10 },
          { key: "I_DC", label: "Current", unit: "A", mode: "percent", percent: 10 },
        ],
      }),
    });
    batch = made.batch || made;
  }
  await make({
    name: "Bipole sensitivity: Batch field sweep 1",
    input_kind: "batch",
    input_id: batch.id,
    input_label: batch.name,
    analysis: "batch-sweep",
    options: { mesh: "standard", subset: "all" },
  });

  // A new user sees the example project in Basic.
  await call(`/${pid}`, { method: "PATCH", body: JSON.stringify({ ui_mode: "basic" }) });

  const runs = await waitForRuns(pid);
  for (const r of runs) console.log(`${r.status.padEnd(6)} ${r.name}`);
  console.log(`project ${pid}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

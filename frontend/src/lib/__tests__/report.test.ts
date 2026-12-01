/**
 * The run report and the methods paragraph: what each says about a run, in
 * which order, and that the HTML they become is escaped, self-contained and
 * laid out for print.
 */

import { describe, expect, it } from "vitest";
import { buildReport, reportVersion, type ReportFigureInput } from "@/lib/report/build";
import { optionRows, provenanceFacts, resultLayout, routeSummaryTable } from "@/lib/report/facts";
import { escapeHtml, renderReportHtml, safeImageSrc, type ReportDocument } from "@/lib/report/html";
import { MESH_PRESETS, dateInWords, methodsParagraph } from "@/lib/report/methods";
import { reportFigureSpec, withRunColourScale } from "@/lib/report/figures";
import { formatBytes, reportFileName } from "@/lib/report/output";
import type { Run, RunItem, RunProvenance, SingleRunResults } from "@/types/runs";

/* ── Fixtures ── */

const PNG = "data:image/png;base64,iVBORw0KGgo=";

function provenance(extra: Partial<RunProvenance> = {}): RunProvenance {
  return {
    app_version: "2.4.2",
    python: "3.12.10 (main)",
    platform: "Windows 11",
    packages: { numpy: "1.26.4", scipy: "1.13.1" },
    wmm: { model: "WMM-2025", valid_from: 2025, valid_to: 2030, release_date: "2024-11-13" },
    analysis: "hvac-cross-section",
    N_calc: 10,
    batch_workers: 1,
    requested_options: {},
    geometry_warnings: [],
    recorded_at: "2026-10-09T12:00:00+00:00",
    ...extra,
  };
}

function makeRun(extra: Partial<Run> = {}): Run {
  return {
    id: "r1",
    project_id: "p1",
    name: "Export cable <A> & co",
    input_kind: "file",
    input_id: "f1",
    input_label: "Export cable",
    secondary_input_id: null,
    analysis: "hvac-cross-section",
    options: { mesh: "fine", x_min: -1, x_max: 1, y_min: -1, y_max: 1, z_pos: "", colorscale: "viridis" },
    status: "done",
    progress_done: 1,
    progress_total: 1,
    error_message: null,
    endpoint: "/api/hvac-nonmag/calculate",
    duration_ms: 3200,
    created_at: "2026-10-09T12:00:00+00:00",
    started_at: "2026-10-09T12:00:00+00:00",
    finished_at: "2026-10-09T12:00:03+00:00",
    input_snapshot: {
      kind: "file",
      category: "cable",
      sub_type: "hvac",
      name: "Export cable",
      tag: "export",
      magnetic: false,
      params: { p_c: "2.75", s: "0.1046", r_AC: "0.1225", f: "50", I_AC: "1000", buried: "false" },
    },
    secondary_snapshot: null,
    plots: {},
    results: {
      max_bfield_uT: 1234.5678,
      min_bfield_uT: 1.5,
      sheath_reduction: 0.91,
      b_norm_definition: "phasor RMS-like norm sqrt(|Br|^2+|Bphi|^2+|Bz|^2); see max_b_instantaneous_uT",
      distance_to_level_uT: { "1.0": null, "10.0": 2.345 },
      r_max_m: 3,
      max_b_instantaneous_uT: 1500,
      ellipticity: 0.2,
    },
    provenance: provenance({
      resolved_window: { mesh: "fine", x_min: -1, x_max: 1, y_min: -1, y_max: 1, z_pos: 1.375 },
    }),
    ...extra,
  };
}

/* ── Methods paragraph ── */

describe("the methods paragraph", () => {
  it("describes an HVAC run: model, harmonics, mesh, plane, window, software and version", () => {
    const text = methodsParagraph(makeRun());
    expect(text).toContain("three-core HVAC cable “Export cable”");
    expect(text).toContain(
      "helices of radius 0.06039 m (s / √3 for a conductor spacing s of 0.1046 m) with a conductor lay length of 2.75 m",
    );
    expect(text).toContain("of 1000 A at 50 Hz");
    expect(text).toContain("summed over 10 harmonics");
    expect(text).toContain("at the axial plane z = 1.375 m");
    expect(text).toContain("the fine graded polar mesh (0.25 mm between rings at the cable surface, 720 spokes)");
    expect(text).toContain("over x from −1 to 1 m and y from −1 to 1 m");
    expect(text).toContain(
      "made with ElectroFISH, version 2.4.2, developed by the University of Southampton, Electrical Power Engineering group.",
    );
    expect(text).not.toContain("armour");
    expect(text).not.toMatch(/\s{2}/);
  });

  it("adds the armour with its complex permeability when the cable has one", () => {
    const run = makeRun();
    const snapshot = { ...run.input_snapshot!, magnetic: true, params: { N: "110", mu_r_real: "100", mu_r_imag: "-50" } };
    const text = methodsParagraph({ ...run, input_snapshot: snapshot });
    expect(text).toContain("The magnetic armour of 110 wires was represented by a per-harmonic armour reduction factor");
    expect(text).toContain("µr = 100 − 50j");
  });

  it("describes a DC run with its configuration, Earth field and the DC mesh", () => {
    const run = makeRun({
      analysis: "dc-cross-section",
      input_snapshot: {
        kind: "file",
        category: "cable",
        sub_type: "dc_bipole",
        name: "HVDC link",
        tag: "",
        magnetic: false,
        params: {
          cable_config: "monopole_return",
          I_DC: "1500",
          r_DC: "0.06",
          B_earth_X: "9578",
          B_earth_Y: "-2588",
          B_earth_Z: "53601",
          cable_angle: "15.119",
          cable_slope: "0",
        },
      },
    });
    const text = methodsParagraph(run);
    expect(text).toContain("DC cable “HVDC link”");
    expect(text).toContain("a monopole with a separate return cable carrying −I, with I = 1500 A and a conductor radius of 0.06 m");
    expect(text).toContain("(X, Y, Z) = (9578, −2588, 53601) nT");
    expect(text).toContain("for an azimuth of 15.119° and an inclination of 0°");
    expect(text).toContain("the fine graded polar mesh (0.5 mm between rings at each conductor surface, 480 spokes)");
    expect(text).not.toContain("harmonics");
  });

  it("names the WMM model, the date in words and the relief model for a route profile", () => {
    const run = makeRun({
      analysis: "dc-route-profile",
      options: { step_size: 100, bathymetry: "global", angle_threshold: 1, date: "01/02/2026", bearing_mode: "route" },
      input_snapshot: { kind: "file", category: "cable", sub_type: "dc_bipole", name: "Link", tag: "", magnetic: false, params: { I_DC: "1000" } },
      secondary_snapshot: { kind: "file", category: "wmm", sub_type: "line", name: "Route A", tag: "", magnetic: false, params: {} },
      results: { explorer: { relief: { name: "ETOPO 2022" } } } as unknown as SingleRunResults,
      provenance: provenance({ analysis: "dc-route-profile", resolved_date: "13/10/2026" }),
    });
    const text = methodsParagraph(run);
    expect(text).toContain("followed along the route “Route A”, resampled every 100 m");
    expect(text).toContain("the World Magnetic Model (WMM-2025, through the pygeomag package) gave the Earth’s field for 13 October 2026");
    expect(text).toContain("ETOPO 2022 Global Relief Model at 60 arc seconds");
    expect(text).toContain("doi:10.25921/fd45-gt74");
    expect(text).toContain("more than 1°");

    const fixed = methodsParagraph({ ...run, options: { ...run.options, bathymetry: "none", water_depth: "40" } });
    expect(fixed).toContain("the water depth was fixed at 40 m");
    expect(fixed).not.toContain("ETOPO");
    expect(text).not.toContain("installation changed");
    expect(text).not.toContain("sensor level");
  });

  it("names the installation stretches and the sensor level of a route profile", () => {
    const run = makeRun({
      analysis: "dc-route-profile",
      options: { step_size: 100, bathymetry: "global", cover_segments: "0, 100, buried, 2\n100, 150, surface" },
      input_snapshot: { kind: "file", category: "cable", sub_type: "dc_bipole", name: "Link", tag: "", magnetic: false, params: { I_DC: "1000" } },
      results: {
        explorer: { relief: { name: "ETOPO 2022" } },
        buried_km: 100.0198,
        surface_laid_km: 50.01,
        berm_km: 0,
        sensor_level: "5 m above the seabed",
      } as unknown as SingleRunResults,
    });
    const text = methodsParagraph(run);
    expect(text).toContain("The installation changed along the route, 100 km buried and 50.01 km laid on the seabed,");
    expect(text).toContain("also recorded at a sensor level 5 m above the seabed.");
  });

  it("describes a WMM grid run with its resolution and date", () => {
    const text = methodsParagraph(
      makeRun({
        analysis: "wmm-grid-map",
        options: { resolution: "0.5", date: "05/03/2026" },
        input_snapshot: { kind: "file", category: "wmm", sub_type: "grid", name: "North Sea", tag: "", magnetic: false, params: {} },
        provenance: provenance({ resolved_date: undefined }),
      }),
    );
    expect(text).toContain("over the area “North Sea”");
    expect(text).toContain("for 5 March 2026");
    expect(text).toContain("at 0.5° resolution");
  });

  it("falls back to the catalogue's own words, and to a placeholder version", () => {
    const run = makeRun({ analysis: "bathymetry-map", provenance: null, options: {} });
    expect(methodsParagraph(run)).toContain("version [Version]");
    expect(methodsParagraph(run, "2.5.0")).toContain("version 2.5.0");
    const unknown = methodsParagraph(makeRun({ analysis: "some-new-analysis" as Run["analysis"] }));
    expect(unknown).toMatch(/^The some-new-analysis analysis was run on the file “Export cable”\./);
  });

  it("writes dates so they cannot be misread", () => {
    expect(dateInWords("13/10/2026")).toBe("13 October 2026");
    expect(dateInWords("1/2/2026")).toBe("1 February 2026");
    expect(dateInWords("")).toBeNull();
    expect(dateInWords("2026-10-13")).toBe("2026-10-13");
  });

  it("keeps the mesh presets the backend uses", () => {
    expect(MESH_PRESETS.hvac.fine).toEqual({ h0mm: 0.25, spokes: 720 });
    expect(MESH_PRESETS.dc.ultra).toEqual({ h0mm: 0.1, spokes: 720 });
  });
});

/* ── Facts ── */

describe("a run's facts", () => {
  it("labels options in the catalogue's words, with choice labels and units", () => {
    const rows = optionRows(makeRun());
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(byKey.mesh).toMatchObject({ label: "Mesh", value: "Fine (recommended)", plain: true });
    expect(byKey.x_min).toMatchObject({ label: "X min", value: "-1", unit: "m" });
    expect(byKey.z_pos).toMatchObject({ label: "Axial plane z", value: "Auto (backend default)", muted: true });
  });

  it("lays results out as the Results tab does", () => {
    const layout = resultLayout(makeRun().results as SingleRunResults);
    expect(layout.headline).toMatchObject({ label: "Peak resultant |B|", value: "1235", unit: "µT" });
    expect(layout.definition).toContain("The phasor norm");
    const titles = layout.groups.map((g) => g.title);
    expect(titles).toEqual(["Summary", "Distance to reference level", "Magnetic polarisation"]);
    const levels = layout.groups[1];
    expect(levels.rows[0]).toMatchObject({ label: "Distance to 1 µT", value: "Not reached within 3 m", muted: true });
    expect(levels.rows[1]).toMatchObject({ label: "Distance to 10 µT", value: "2.35", unit: "m" });
    expect(layout.groups[0].rows.map((r) => r.key)).toEqual(["min_bfield_uT", "sheath_reduction", "r_max_m"]);
  });

  it("leaves lists of records out of the summary and tables the summary by distance", () => {
    const results = {
      total_distance_km: 12.5,
      summary_bin_km: 5,
      points: [{ lon: 1, lat: 50 }],
      km_summary: [
        { from_km: 0, to_km: 5, samples: 51, width_max_m: 12.345678, installation: "buried" },
        { from_km: 5, to_km: 10, samples: 50, width_max_m: null, installation: "surface, berm" },
      ],
    } as unknown as SingleRunResults;
    const layout = resultLayout(results);
    const keys = layout.groups.flatMap((g) => g.rows.map((r) => r.key));
    expect(keys).toEqual(["total_distance_km", "summary_bin_km"]);
    const table = routeSummaryTable(results)!;
    expect(table.columns.map((c) => [c.label, c.unit])).toEqual([
      ["From", "km"],
      ["To", "km"],
      ["Samples", ""],
      ["Largest disturbed width", "m"],
      ["Installation", ""],
    ]);
    expect(table.rows[0]).toEqual(["0", "5", "51", "12.35", "Buried"]);
    expect(table.rows[1][3]).toBe("—");
    expect(table.note).toBe("Stretches of 5 km along the route.");
    expect(routeSummaryTable({})).toBeNull();
  });

  it("reads the provenance record, with the release date written unambiguously", () => {
    const facts = provenanceFacts(makeRun())!;
    const rows = Object.fromEntries(facts.groups.flatMap((g) => g.rows.map((r) => [r.key, r.value])));
    expect(rows.wmm).toBe("WMM-2025, valid 2025 – 2030, released 13 Nov 2024");
    expect(rows.ncalc).toBe("10");
    expect(rows.app).toBe("2.4.2");
    expect(rows.python).toBe("3.12.10");
    expect(rows.mesh).toBe("Fine");
    expect(rows.z).toBe("1.375");
    expect(provenanceFacts(makeRun({ provenance: null }))).toBeNull();
  });
});

/* ── HTML ── */

describe("the report document", () => {
  it("escapes text and accepts only embedded images", () => {
    expect(escapeHtml(`<b>"x" & 'y'</b>`)).toBe("&lt;b&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/b&gt;");
    expect(safeImageSrc(PNG)).toBe(PNG);
    expect(safeImageSrc("https://example.com/x.png")).toBeNull();
    expect(safeImageSrc('data:image/png;base64,AAA" onerror="x')).toBeNull();
  });

  it("is one self-contained, light, A4 document", () => {
    const doc: ReportDocument = {
      title: "Run <1>",
      subtitle: "Cross-section field map",
      description: "",
      meta: [{ label: "App version", value: "2.4.2" }],
      sections: [
        {
          id: "figures",
          title: "Figures",
          blocks: [
            {
              kind: "figure",
              number: 1,
              images: [{ src: PNG, widthMm: 150, heightMm: 120, alt: "|B| map" }],
              title: "|B| field magnitude",
              detail: "z = 1.375 m",
            },
            {
              kind: "figure",
              number: 2,
              images: [{ src: "javascript:alert(1)", widthMm: 150, heightMm: 120, alt: "bad" }],
              title: "Dropped image",
            },
          ],
        },
      ],
      footer: "Report made with ElectroFISH 2.4.2.",
    };
    const html = renderReportHtml(doc);
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain("<title>Run &lt;1&gt;</title>");
    expect(html).toContain("@page { size: A4;");
    expect(html).toContain("color-scheme: light");
    expect(html).toContain("break-inside: avoid");
    expect(html).toContain(`<img src="${PNG}" alt="|B| map" style="width:150mm">`);
    expect(html).toContain("<figcaption><b>Figure 1.</b> |B| field magnitude. <span class=\"detail\">z = 1.375 m</span></figcaption>");
    expect(html).not.toContain("javascript:");
    expect(html).not.toMatch(/<(script|link)\b/);
    expect(html).not.toMatch(/https?:\/\//);
  });

  it("sets long key/value lists two pairs to a line", () => {
    const rows = Array.from({ length: 9 }, (_, i) => ({ key: `k${i}`, label: `Label ${i}`, value: String(i) }));
    const html = renderReportHtml({
      title: "t",
      subtitle: "s",
      description: "",
      meta: [],
      sections: [{ id: "a", title: "A", blocks: [{ kind: "facts", rows }] }],
      footer: "",
    });
    expect(html).toContain('<table class="facts two">');
    expect((html.match(/<tr>/g) ?? []).length).toBe(5);
  });
});

/* ── The report of a run ── */

describe("the report of a run", () => {
  const figure = (key: string, title: string): ReportFigureInput => ({
    key,
    title,
    images: [{ src: PNG, widthMm: 150, heightMm: 100, alt: title }],
  });

  it("says everything, in order, with figures numbered on into the derived views", () => {
    const run = makeRun({ notes: "Check the burial case." });
    const doc = buildReport({
      run,
      figures: [figure("magnetic_surface", "|B| field magnitude"), figure("radial_profile", "|B| against distance")],
      figureProblems: [{ title: "Electric field", reason: "The width must be more than 0." }],
      views: [
        { kind: "Slice", title: "|B| along y = 0 m", detail: "Horizontal line, 200 samples", sourceTitle: "|B| field magnitude", images: [figure("v", "x").images[0]] },
        { kind: "Difference", title: "|B|, difference", detail: "", sourceTitle: "|B| field magnitude", images: [], error: "The compared run is no longer available." },
      ],
      generatedAt: new Date("2026-10-09T13:00:00Z"),
    });
    expect(doc.title).toBe("Export cable <A> & co");
    expect(doc.subtitle).toBe("Cross-section field map");
    expect(doc.sections.map((s) => s.id)).toEqual([
      "notes",
      "input",
      "options",
      "results",
      "figures",
      "derived-views",
      "methods",
      "model",
      "provenance",
      "cite",
    ]);
    expect(doc.meta.find((m) => m.label === "App version")?.value).toBe("2.4.2");
    expect(doc.meta.find((m) => m.label === "Status")?.value).toBe("Finished in 3.2 s");

    const numbers = doc.sections.flatMap((s) => s.blocks).flatMap((b) => (b.kind === "figure" ? [b.number] : []));
    expect(numbers).toEqual([1, 2, 3]);

    const html = renderReportHtml(doc);
    expect(html).toContain("<h1>Export cable &lt;A&gt; &amp; co</h1>");
    expect(html).toContain("<b>Figure 3.</b> Slice: |B| along y = 0 m.");
    expect(html).toContain("Difference: |B|, difference. Not drawn: The compared run is no longer available.</p>");
    expect(html).toContain("Electric field: The width must be more than 0.");
    expect(html).toContain("summed over 10 harmonics");
    expect(html).toContain("Assumptions");
    expect(html).toContain("@misc{electrofish2026,");
    expect(html).toContain("Joanna Rzempoluch");
    expect(html).not.toContain("[Authors]");
    expect(html).toContain("https://doi.org/10.5281/zenodo.");
    expect(html).toContain("Peak resultant |B|");
  });

  it("leaves the derived views out when asked, and reports a batch by its members", () => {
    const items: RunItem[] = [
      { id: 2, run_id: "b", file_id: "f2", run_number: 2, params: { I_DC: 1200 }, peak_b: 20.5, peak_e: null, status: "error", error_message: "Bad", duration_ms: 5 },
      { id: 1, run_id: "b", file_id: "f1", run_number: 1, params: { I_DC: 1100 }, peak_b: 18.25, peak_e: null, status: "done", error_message: null, duration_ms: 5 },
    ];
    const run = makeRun({
      input_kind: "batch",
      analysis: "batch-sweep",
      input_snapshot: {
        kind: "batch",
        name: "Current sweep",
        tag: "sweep",
        cable_model_type: "dc_bipole",
        batch_mode: "cable",
        total_runs: 2,
        base_params: { I_DC: "1000", r_DC: "0.06" },
        sweep_config: { parameters: [{ key: "I_DC", label: "Current", unit: "A", min: 1100, max: 1200, values: [1100, 1200] }] },
        parent_file_name: "Parent",
      } as unknown as Run["input_snapshot"],
      results: { total: 2, done: 1, failed: 1, peak_b_max: 20.5, peak_b_min: 18.25, swept_keys: ["I_DC"], series: [] },
    });
    const doc = buildReport({ run, items, figures: [], views: null, generatedAt: new Date("2026-10-09T13:00:00Z") });
    expect(doc.sections.map((s) => s.id)).not.toContain("derived-views");
    const results = doc.sections.find((s) => s.id === "results")!;
    const table = results.blocks.find((b) => b.kind === "table");
    expect(table && table.kind === "table" && table.columns.map((c) => c.label)).toEqual(["Run", "Current", "Peak |B|", "Peak |E|", "Status"]);
    expect(table && table.kind === "table" && table.rows).toEqual([
      ["1", "1100", "18.25", "—", "Done"],
      ["2", "1200", "20.5", "—", "Failed: Bad"],
    ]);
    const figures = doc.sections.find((s) => s.id === "figures")!;
    expect(figures.blocks[0]).toMatchObject({ kind: "paragraph", tone: "muted" });
  });

  it("names the version the run recorded, else the app's, else a placeholder", () => {
    expect(reportVersion(makeRun(), "9.9.9")).toBe("2.4.2");
    expect(reportVersion(makeRun({ provenance: null }), "2.5.0")).toBe("2.5.0");
    expect(reportVersion(makeRun({ provenance: null }))).toBe("[Version]");
  });

  it("names and sizes the file", () => {
    expect(reportFileName("Export cable · Cross-section field map · #3")).toBe("export-cable-cross-section-field-map-3-report.html");
    expect(formatBytes(900)).toBe("1 KB");
    expect(formatBytes(4.2 * 1024 * 1024)).toBe("4.2 MB");
  });
});

/* ── Figures ── */

describe("how a plot is set on the report's page", () => {
  const base = { title: "T", subtitle: "S", xlabel: "x (m)", ylabel: "y (m)" };
  it("draws maps a text width wide and to scale, lines at 3:2 and polar plots square, on white, untitled", () => {
    const map = reportFigureSpec({ ...base, type: "heatmap", x: [-1, 1], y: [-1, 1], z: [[1, 2], [3, 4]], zlabel: "|B| (µT)" }, 150);
    expect(map).toMatchObject({ unit: "mm", width: 150, aspect: "auto", dpi: 150, theme: "paper", showTitle: false, showSubtitle: false });
    const line = reportFigureSpec({ ...base, type: "line", x: [0, 1], y: [1, 2] }, 200);
    expect(line).toMatchObject({ width: 150, aspect: "3:2", dpi: 200 });
    const polar = reportFigureSpec({ ...base, type: "polar", theta: [0, 90], r: [1, 2] }, 150);
    expect(polar).toMatchObject({ width: 100, aspect: "1:1" });
    expect(reportFigureSpec({ ...base, type: "line", x: [0, 1], y: [1, 2] }, 150, true).width).toBe(85);
  });

  it("applies the run's colour scale to its maps, except two-sided palettes", () => {
    const plots = {
      a: { ...base, type: "heatmap" as const, colorscale: "viridis" },
      b: { ...base, type: "heatmap" as const, colorscale: "RdBu_r" },
      c: { ...base, type: "line" as const },
    };
    const out = withRunColourScale(plots, "magma");
    expect(out.a.colorscale).toBe("magma");
    expect(out.b.colorscale).toBe("RdBu_r");
    expect(out.c.colorscale).toBeUndefined();
    expect(withRunColourScale(plots, undefined)).toBe(plots);
  });
});

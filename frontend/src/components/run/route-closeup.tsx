/**
 * The chosen point of a route at true scale.
 *
 * A cutaway in the cable frame, in metres, with nothing exaggerated: the
 * field's cross-section stands as the front face, the cable runs back from it
 * through the seabed, and the level being explored — the seabed, or the sea
 * surface above it — carries the field it sees, with the width disturbed past
 * the threshold marked. The face is the explorer's graded polar mesh drawn as
 * triangles (`lib/route-closeup-geometry.ts`), coloured exactly as the 2D
 * panel beside it, so it stays sharp and the conductors round however close
 * the camera comes. The model is two-dimensional, the same all along a
 * straight stretch of cable, so the levels are the cross-section's profile
 * carried back along the route.
 *
 * Loaded lazily with three.js; drawn on demand like the route overview.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { Navigation2 } from "lucide-react";
import type { PlotData, ViewState } from "@/components/D3Plot";
import { convertLabel, plotValueFactor } from "@/lib/unit-prefs";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import { colorRamp, colorSettings, colorbarStops, prefersLogColor, valueToT } from "@/components/plot/color";
import { dataExtents } from "@/components/plot/scales";
import { TOKENS, interpolatorFor } from "@/components/plot/theme";
import { makeInitialView } from "@/components/plot/view-reducer";
import { LIGHTS } from "@/components/run/route-3d-theme";
import { createViewer, disposeObject, type Viewer } from "@/components/run/three-viewer";
import { polarGrid, polarIsolineSegments } from "@/lib/polar-mesh";
import { fmtNum } from "@/lib/plot-ops";
import { GestureHints } from "@/components/ui/gesture-hints";
import { orbitHints } from "@/lib/gesture-hints";
import {
  cameraPreset,
  closeUpBox,
  cylinderScale,
  disturbedBand,
  faceUVs,
  metresPerPixel,
  niceLength,
  northInCloseUp,
  polarFaceMesh,
  profileAcross,
  sheetSamples,
  type CloseUpBox,
} from "@/lib/route-closeup-geometry";
import type { Level, QuantityDef } from "@/lib/route-explorer-plan";
import { prepareFrame, type Conductor, type RouteAt } from "@/lib/route-field";
import { cn } from "@/lib/utils";
import type { RouteExplorerInfo } from "@/types/runs";

/** The colour choices of the 2D panel, so both views colour alike. */
export type ColorView = Pick<ViewState, "colorscale" | "colorRange" | "logColor">;

export interface RouteCloseUpProps {
  explorer: RouteExplorerInfo;
  /** The route at the chosen point. */
  at: RouteAt | null;
  level: Level;
  quantity: QuantityDef;
  /** The cross-section the 2D panel shows: a polar-mesh heatmap with the threshold line. */
  section: PlotData | null;
  colorView: ColorView | null;
  /** The sea surface above the cable centre (m), at the sea-surface and sensor levels. */
  surfaceHeight: number | null;
  /** The sensor level above the cable centre (m), at the sensor level. */
  sensorHeight?: number | null;
  /** The direction change (°) that marks the disturbed width. */
  threshold: number;
  height: number;
}

const FOV = 35;
/** A cable is never drawn thinner than this on screen. */
const CABLE_MIN_PX = 3;
/** Texels in the colour ramp the face and the level are coloured from. */
const RAMP_STEPS = 1024;
const SCALE_BAR_PX = 96;

type Preset = "oblique" | "face";

function rampTexture(name: string): THREE.DataTexture {
  const rgb = colorRamp(interpolatorFor(name));
  const steps = rgb.length / 3;
  const data = new Uint8Array(steps * 4);
  for (let i = 0; i < steps; i++) {
    data[i * 4] = rgb[i * 3];
    data[i * 4 + 1] = rgb[i * 3 + 1];
    data[i * 4 + 2] = rgb[i * 3 + 2];
    data[i * 4 + 3] = 255;
  }
  const texture = new THREE.DataTexture(data, steps, 1, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/**
 * A label pinned to a point of the scene. The renderer positions the outer
 * element with its own transform, so the offset goes on the inner one.
 */
function labelObject(text: string, className?: string): CSS2DObject {
  const outer = document.createElement("div");
  const inner = document.createElement("span");
  inner.className = cn(
    "block whitespace-nowrap rounded-sm bg-sunken/80 px-1.5 py-0.5 font-sans text-meta text-ink-2",
    className,
  );
  inner.textContent = text;
  outer.appendChild(inner);
  return new CSS2DObject(outer);
}

/** A dashed horizontal line across the face at height `y`. */
function faceLine(x0: number, x1: number, y: number, z: number, dash: number): THREE.Line {
  const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x0, y, z), new THREE.Vector3(x1, y, z)]);
  const line = new THREE.Line(
    geometry,
    new THREE.LineDashedMaterial({ color: TOKENS.caution, dashSize: dash, gapSize: dash * 0.6 }),
  );
  line.computeLineDistances();
  return line;
}

export default function RouteCloseUp({
  explorer,
  at,
  level,
  quantity,
  section,
  colorView,
  surfaceHeight,
  sensorHeight = null,
  threshold,
  height,
}: RouteCloseUpProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const scaleBarRef = useRef<HTMLDivElement>(null);
  const scaleTextRef = useRef<HTMLSpanElement>(null);
  const northRef = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [preset, setPreset] = useState<Preset>("oblique");
  const [cablesThickened, setCablesThickened] = useState(false);

  /** Objects rebuilt with the window, and those refreshed at every point. */
  const sceneRef = useRef<{
    face: THREE.Mesh | null;
    faceLines: THREE.Group | null;
    sheets: THREE.Group | null;
    cables: THREE.Group | null;
    edges: THREE.LineSegments | null;
    labels: THREE.Group | null;
    ramp: { name: string; texture: THREE.DataTexture } | null;
    box: CloseUpBox | null;
    northAngle: number;
  }>({ face: null, faceLines: null, sheets: null, cables: null, edges: null, labels: null, ramp: null, box: null, northAngle: 0 });

  const layout = explorer.layout as Conductor[];
  const spec = section?.polar_mesh ?? null;
  const window = useMemo(
    () =>
      section && Array.isArray(section.x) && Array.isArray(section.y)
        ? {
            x0: Number(section.x[0]),
            x1: Number(section.x[1]),
            y0: Number(section.y[0]),
            y1: Number(section.y[1]),
          }
        : null,
    [section],
  );
  const windowKey = window && spec ? `${window.x0},${window.x1},${window.y0},${window.y1},${spec.r.length},${spec.theta.length}` : "";

  /* The 2D panel's colours: its own colour choices on top of the map's defaults.
     The panel shows the viewer's units, so a range chosen there is taken back
     to the stored values the face and sheets are coloured from. */
  const prefs = useUnitPrefs();
  const unitFactor = section ? plotValueFactor(section, prefs) : 1;
  const settings = useMemo(() => {
    if (!section) return null;
    const base = makeInitialView(dataExtents(section), { logColor: prefersLogColor(section) });
    const range = colorView?.colorRange;
    const view = colorView
      ? { ...colorView, colorRange: range ? ([range[0] / unitFactor, range[1] / unitFactor] as [number, number]) : range }
      : {};
    return colorSettings(section, { ...base, ...view });
  }, [section, colorView, unitFactor]);

  /** The level the camera was last framed for (per viewer). */
  const lastLevelRef = useRef<Level | null>(null);

  /* ── Mount ── */
  useEffect(() => {
    const host = hostRef.current;
    const scene = sceneRef.current;
    if (!host) return;
    let viewer: Viewer;
    try {
      viewer = createViewer(host, { background: new THREE.Color(TOKENS.panel).getHex(), fov: FOV });
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
      return;
    }
    viewer.renderer.localClippingEnabled = true;
    viewer.scene.add(new THREE.AmbientLight(0xffffff, LIGHTS.ambient));
    const sun = new THREE.DirectionalLight(0xffffff, LIGHTS.sun);
    sun.position.set(0.5, 1, 0.8);
    viewer.scene.add(sun);
    viewer.controls.maxPolarAngle = 0.62 * Math.PI;

    /* Each frame: cables at least a few pixels wide, the scale bar and the north arrow. */
    const scratch = new THREE.Vector3();
    const keepThick = () => {
      const state = sceneRef.current;
      const box = state.box;
      const { height: h, width: w } = viewer.size();
      if (!box || h === 0) return;
      let thickened = false;
      for (const cable of state.cables?.children ?? []) {
        const r = Number(cable.userData.radius);
        const [cx, cy] = cable.userData.centre as [number, number];
        const zNear = Math.max(-box.depth, Math.min(0, viewer.camera.position.z));
        const d = viewer.camera.position.distanceTo(scratch.set(cx, cy, zNear));
        const k = cylinderScale(r, d, FOV, h, CABLE_MIN_PX);
        cable.scale.set(k, 1, k);
        if (k > 1.01) thickened = true;
      }
      setCablesThickened((prev) => (prev === thickened ? prev : thickened));

      const distance = viewer.camera.position.distanceTo(viewer.controls.target);
      const mpp = metresPerPixel(distance, FOV, h);
      const length = niceLength(SCALE_BAR_PX * mpp);
      if (scaleBarRef.current && scaleTextRef.current && length > 0) {
        scaleBarRef.current.style.width = `${Math.round(length / mpp)}px`;
        scaleTextRef.current.textContent = `${fmtNum(length, 3)} m`;
      }
      // Looking straight at the face, labels behind it would float over it.
      const view = viewer.controls.target.clone().sub(viewer.camera.position).normalize();
      for (const label of state.labels?.children ?? []) {
        if (label.userData.behind) label.visible = view.z > -0.97;
      }

      if (northRef.current) {
        const [nx, nz] = northInCloseUp(state.northAngle);
        const a = viewer.controls.target.clone().project(viewer.camera);
        const b = viewer.controls.target
          .clone()
          .add(new THREE.Vector3(nx, 0, nz).multiplyScalar(distance * 0.1))
          .project(viewer.camera);
        const angle = Math.atan2((b.x - a.x) * w, (b.y - a.y) * h);
        northRef.current.style.transform = `rotate(${angle}rad)`;
      }
    };
    viewer.beforeRender.add(keepThick);

    viewerRef.current = viewer;
    return () => {
      viewer.dispose();
      viewerRef.current = null;
      lastLevelRef.current = null;
      scene.ramp?.texture.dispose();
      Object.assign(scene, {
        face: null,
        faceLines: null,
        sheets: null,
        cables: null,
        edges: null,
        labels: null,
        ramp: null,
        box: null,
      });
    };
  }, []);

  /* ── The colour ramp ── */
  const paletteName = settings?.name ?? "viridis";
  useEffect(() => {
    const state = sceneRef.current;
    if (state.ramp?.name === paletteName) return;
    state.ramp?.texture.dispose();
    state.ramp = { name: paletteName, texture: rampTexture(paletteName) };
    for (const mesh of [state.face, ...(state.sheets?.children ?? [])]) {
      const material = (mesh as THREE.Mesh | null)?.material as THREE.MeshBasicMaterial | undefined;
      if (material?.map) {
        material.map = state.ramp.texture;
        material.needsUpdate = true;
      }
    }
    viewerRef.current?.invalidate();
  }, [paletteName]);

  /* ── Geometry that follows the window: the face, the cables, the box ── */
  useEffect(() => {
    const viewer = viewerRef.current;
    const state = sceneRef.current;
    if (!viewer) return;
    if (!window || !spec || !section?.z) {
      // Nothing at this point (on land, at the sea surface): an empty view.
      for (const key of ["face", "faceLines", "sheets", "cables", "edges", "labels"] as const) {
        disposeObject(state[key]);
        state[key] = null;
      }
      state.box = null;
      viewer.invalidate();
      return;
    }
    if (!state.ramp) state.ramp = { name: paletteName, texture: rampTexture(paletteName) };
    const box = closeUpBox(window);
    state.box = box;
    const w = box.x1 - box.x0;
    const eps = w * 5e-4;

    // The face: the polar mesh, clipped to the window.
    const { positions, index } = polarFaceMesh(spec, section.z, window);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(new Float32Array((positions.length / 3) * 2), 2));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    const clipping = [
      new THREE.Plane(new THREE.Vector3(1, 0, 0), -window.x0),
      new THREE.Plane(new THREE.Vector3(-1, 0, 0), window.x1),
      new THREE.Plane(new THREE.Vector3(0, 1, 0), -window.y0),
      new THREE.Plane(new THREE.Vector3(0, -1, 0), window.y1),
    ];
    const face = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({ map: state.ramp.texture, side: THREE.DoubleSide, clippingPlanes: clipping }),
    );
    disposeObject(state.face);
    state.face = face;
    viewer.scene.add(face);

    // One cylinder per conductor at its true radius, just proud of the face.
    disposeObject(state.cables);
    const cables = new THREE.Group();
    for (const [cx, cy, , r] of layout) {
      const length = box.depth + eps;
      const cylinder = new THREE.Mesh(
        new THREE.CylinderGeometry(r, r, length, 48, 1),
        new THREE.MeshLambertMaterial({ color: TOKENS.ink2 }),
      );
      cylinder.rotation.x = Math.PI / 2;
      cylinder.position.set(cx, cy, eps - length / 2);
      cylinder.userData = { radius: r, centre: [cx, cy] };
      cables.add(cylinder);
    }
    state.cables = cables;
    viewer.scene.add(cables);

    // The box's edges.
    disposeObject(state.edges);
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(w, box.y1 - box.y0, box.depth)),
      new THREE.LineBasicMaterial({ color: TOKENS.ruleStrong }),
    );
    edges.position.set((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, -box.depth / 2);
    state.edges = edges;
    viewer.scene.add(edges);

    viewer.setBounds(
      new THREE.Box3(new THREE.Vector3(box.x0, box.y0, -box.depth), new THREE.Vector3(box.x1, box.y1, eps * 4)),
    );
    const minRadius = Math.min(...layout.map((c) => c[3]));
    viewer.controls.minDistance = Math.max(3 * minRadius, w * 0.002);
    viewer.controls.maxDistance = 3 * Math.hypot(w, box.y1 - box.y0, box.depth);
    viewer.controls.cursor.set((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, -box.depth / 2);
    viewer.controls.maxTargetRadius = Math.hypot(w, box.y1 - box.y0, box.depth);

    // A new level (or the first view): frame it.
    if (lastLevelRef.current !== level) {
      lastLevelRef.current = level;
      const { width: vw, height: vh } = viewer.size();
      const view = cameraPreset(box, preset, FOV, vh > 0 ? vw / vh : 1.2);
      viewer.camera.position.set(...view.position);
      viewer.controls.target.set(...view.target);
      viewer.controls.update();
    }
    viewer.invalidate();
    // The face and its window are rebuilt only when the window changes;
    // values, colours and the preset are handled by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowKey, layout]);

  /* ── Values at the point: the face's colours, the lines on it, the level and the labels ── */
  useEffect(() => {
    const viewer = viewerRef.current;
    const state = sceneRef.current;
    const box = state.box;
    if (!viewer || !state.face || !box || !section?.z || !settings || !window) return;
    const toT = (v: number) => valueToT(v, settings);
    const uv = state.face.geometry.getAttribute("uv") as THREE.BufferAttribute;
    faceUVs(section.z, toT, RAMP_STEPS, uv.array as Float32Array);
    uv.needsUpdate = true;

    const w = box.x1 - box.x0;
    const eps = w * 5e-4;
    const dash = w / 80;
    // The seabed line steps where the installation changes along the route.
    const seabedY = at?.seabedLevelM ?? explorer.seabed_y_m;
    const levelY =
      level === "surface" && surfaceHeight !== null
        ? surfaceHeight
        : level === "sensor" && sensorHeight !== null
          ? sensorHeight
          : seabedY;

    // Lines on the face: the seabed, the sea surface, and the threshold.
    disposeObject(state.faceLines);
    const lines = new THREE.Group();
    if (seabedY >= box.y0 && seabedY <= box.y1) lines.add(faceLine(box.x0, box.x1, seabedY, eps * 2, dash));
    if (surfaceHeight !== null && surfaceHeight <= box.y1) lines.add(faceLine(box.x0, box.x1, surfaceHeight, eps * 2, dash));
    if (level === "sensor" && sensorHeight !== null && sensorHeight <= box.y1) {
      lines.add(faceLine(box.x0, box.x1, sensorHeight, eps * 2, dash));
    }
    const grid = polarGrid(section);
    const iso = section.isolines?.[0];
    if (grid && iso?.z && Number.isFinite(iso.level)) {
      const segments = polarIsolineSegments(grid, iso.z, iso.level);
      const positions = new Float32Array((segments.length / 2) * 3);
      for (let i = 0; i < segments.length / 2; i++) {
        positions[i * 3] = segments[i * 2];
        positions[i * 3 + 1] = segments[i * 2 + 1];
        positions[i * 3 + 2] = eps * 3;
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      const isoline = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: TOKENS.ink }));
      (isoline.material as THREE.LineBasicMaterial).clippingPlanes = (
        state.face.material as THREE.MeshBasicMaterial
      ).clippingPlanes;
      lines.add(isoline);
    }
    state.faceLines = lines;
    viewer.scene.add(lines);

    // The levels behind the face: the one explored carries the field it sees.
    disposeObject(state.sheets);
    const sheets = new THREE.Group();
    const xs = sheetSamples(layout, box.x0, box.x1);
    const values =
      at && levelY <= box.y1
        ? profileAcross(layout, explorer.current_A, prepareFrame(at.frame), quantity.quantity, levelY, xs)
        : xs.map(() => null);
    const sheet = (y: number, coloured: boolean, opacity: number) => {
      const positions = new Float32Array(xs.length * 2 * 3);
      const uvs = new Float32Array(xs.length * 2 * 2);
      xs.forEach((x, i) => {
        positions.set([x, y, 0, x, y, -box.depth], i * 6);
        const v = values[i];
        const t = coloured && v !== null ? toT(v) : null;
        const u = t === null ? 0.5 / RAMP_STEPS : (Math.max(0, Math.min(RAMP_STEPS - 1, Math.floor(t * RAMP_STEPS))) + 0.5) / RAMP_STEPS;
        uvs.set([u, 0.5, u, 0.5], i * 4);
      });
      const index: number[] = [];
      for (let i = 0; i < xs.length - 1; i++) {
        const a = i * 2;
        index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
      geometry.setIndex(index);
      const material = coloured
        ? new THREE.MeshBasicMaterial({
            map: state.ramp?.texture ?? null,
            side: THREE.DoubleSide,
            transparent: opacity < 1,
            opacity,
            depthWrite: opacity >= 1,
          })
        : new THREE.MeshBasicMaterial({
            color: TOKENS.raised,
            side: THREE.DoubleSide,
            transparent: true,
            opacity,
            depthWrite: false,
          });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = coloured ? 2 : 3;
      return mesh;
    };
    const seabedInBox = seabedY >= box.y0 && seabedY <= box.y1;
    if (level !== "seabed" && levelY !== seabedY) {
      sheets.add(sheet(levelY, true, 0.92));
      if (seabedInBox) sheets.add(sheet(seabedY, false, 0.55));
    } else if (seabedInBox) {
      // A buried cable shows through its seabed.
      sheets.add(sheet(seabedY, true, (at?.coverKind ?? (explorer.buried ? "buried" : "surface")) !== "surface" ? 0.82 : 1));
    }

    // The disturbed width on the explored level: an edge line where the band
    // ends inside the box, none where it runs out of it.
    const band = disturbedBand(xs, values, threshold);
    const bandEdges = band
      ? [...(band.clippedFrom ? [] : [band.from]), ...(band.clippedTo ? [] : [band.to])]
      : [];
    if (bandEdges.length > 0) {
      const geometry = new THREE.BufferGeometry();
      const y = levelY + eps * 4;
      geometry.setAttribute(
        "position",
        new THREE.BufferAttribute(new Float32Array(bandEdges.flatMap((x) => [x, y, 0, x, y, -box.depth])), 3),
      );
      const edges = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: TOKENS.ink }));
      edges.renderOrder = 4;
      sheets.add(edges);
    }
    state.sheets = sheets;
    viewer.scene.add(sheets);

    // Labels.
    disposeObject(state.labels);
    const labels = new THREE.Group();
    const add = (text: string, x: number, y: number, z: number, className?: string) => {
      const label = labelObject(text, className);
      label.position.set(x, y, z);
      // Behind the face: hidden when the face is seen straight on (see keepThick).
      label.userData.behind = z < 0;
      labels.add(label);
    };
    const kind = at?.coverKind ?? (explorer.buried ? "buried" : "surface");
    if (seabedInBox) add(kind === "berm" ? "Top of the rock berm" : "Seabed", box.x0 + w * 0.08, seabedY, 0, "-translate-y-3");
    if (surfaceHeight !== null && level === "surface" && at?.waterDepthM !== null && at?.waterDepthM !== undefined) {
      add(`Sea surface, water depth ${fmtNum(at.waterDepthM, 3)} m`, box.x0 + w * 0.2, surfaceHeight, 0, "-translate-y-3");
    }
    if (level === "sensor" && sensorHeight !== null && sensorHeight <= box.y1) {
      add("Sensor level", box.x0 + w * 0.2, sensorHeight, 0, "-translate-y-3");
    }
    // The cable's label sits on the face just below the conductors; the
    // disturbed width's at the far end of its band, clear of each other.
    const bottom = Math.min(...layout.map(([, y, , radius]) => y - radius));
    const cableText =
      kind === "buried"
        ? `Cable, centre ${fmtNum(seabedY, 3)} m below the seabed`
        : kind === "berm"
          ? "Cable on the seabed under rock"
          : "Cable on the seabed";
    add(cableText, (box.x0 + box.x1) / 2, Math.max(box.y0, bottom - 0.06 * (box.y1 - box.y0)), eps * 4, "translate-y-2");
    if (band) {
      const change = quantity.quantity === "deviation" ? "compass deviation" : "direction change";
      const sign = quantity.quantity === "deviation" ? "±" : "";
      const what = `${change} over ${sign}${fmtNum(threshold, 3)}°`;
      add(
        band.clippedFrom || band.clippedTo
          ? `Disturbed past the edge of this view (${what})`
          : `Disturbed width ${fmtNum(band.to - band.from, 3)} m (${what})`,
        (band.from + band.to) / 2,
        levelY,
        -box.depth,
        "-translate-y-3",
      );
    }
    state.labels = labels;
    viewer.scene.add(labels);

    state.northAngle = at?.frame.bearingDeg ?? 0;
    viewer.invalidate();
  }, [section, settings, window, at, level, quantity.quantity, surfaceHeight, sensorHeight, threshold, explorer, layout, windowKey]);

  const goTo = (next: Preset) => {
    setPreset(next);
    const viewer = viewerRef.current;
    const box = sceneRef.current.box;
    if (!viewer || !box) return;
    const { width, height: h } = viewer.size();
    const view = cameraPreset(box, next, FOV, h > 0 ? width / h : 1.2);
    viewer.camera.position.set(...view.position);
    viewer.controls.target.set(...view.target);
    viewer.controls.update();
    viewer.invalidate();
  };

  /* The colour bar under the view, from the 2D panel's settings. */
  const bar = useMemo(() => {
    if (!settings) return null;
    const stops = colorbarStops(settings, 32)
      .map((s) => `${s.color} ${(s.offset * 100).toFixed(1)}%`)
      .join(", ");
    const lo = settings.log ? settings.logMin : settings.zmin;
    return { gradient: `linear-gradient(to right, ${stops})`, lo: lo * unitFactor, hi: settings.zmax * unitFactor };
  }, [settings, unitFactor]);

  const zlabel = convertLabel(section?.zlabel ?? "", prefs);
  const legend = `True scale, ${quantity.label.toLowerCase()} at ${
    level === "surface" ? "the sea surface" : level === "sensor" ? "the sensor level" : "the seabed"
  }${cablesThickened ? ", cables drawn at least 3 px wide" : ""}`;

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex h-11 min-w-0 items-center gap-2 border-b border-rule px-3">
        <div role="group" aria-label="Camera" className="ui-segmented h-7 shrink-0">
          {(
            [
              ["oblique", "Oblique"],
              ["face", "Face on"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={preset === value}
              className="ui-segment h-full"
              data-tip={
                value === "face"
                  ? "Turn the camera to look straight at the cross-section, as in the 2D panel."
                  : "Turn the camera to look at the cutaway from the front, right and above."
              }
              onClick={() => goTo(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {bar && (
          <div className="ml-auto flex min-w-0 items-center gap-2">
            <span className="ui-num shrink-0 text-meta text-ink-3">{fmtNum(bar.lo, 3)}</span>
            <div className="h-2 w-28 shrink-0 rounded-sm" style={{ background: bar.gradient }} aria-hidden />
            <span className="ui-num shrink-0 text-meta text-ink-3">{fmtNum(bar.hi, 3)}</span>
            <span
              className="ui-meta min-w-0 truncate"
              title={zlabel}
              data-tip="The colour scale of the cross-section, the same as in the 2D panel."
            >
              {zlabel}
            </span>
          </div>
        )}
      </div>
      <div ref={hostRef} className="relative w-full overflow-hidden bg-panel" style={{ height }}>
        {failed || !section ? (
          <div className="absolute inset-0 z-10 flex items-center justify-center px-6 text-center">
            <p className="ui-help max-w-[44ch]">
              {failed ?? "No cross-section here: the route is on land at this point."}
            </p>
          </div>
        ) : (
          <>
            <div className="pointer-events-none absolute bottom-3 left-3 z-10 flex flex-col items-start gap-1">
              <span ref={scaleTextRef} className="ui-num text-meta text-ink-2" />
              <div ref={scaleBarRef} className="h-1.5 border-x border-b border-ink-2" />
            </div>
            <div
              className="pointer-events-none absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full border border-rule bg-sunken/80"
              title="North"
            >
              <div ref={northRef} className="flex flex-col items-center">
                <Navigation2 className="h-3.5 w-3.5 text-ink-2" aria-hidden />
              </div>
            </div>
          </>
        )}
      </div>
      <div className="flex h-8 shrink-0 items-center gap-6 border-t border-rule bg-sunken px-3">
        <p
          className="min-w-0 max-w-[50%] shrink-0 truncate text-label text-ink-2"
          title={legend}
          data-tip="What the close-up shows. Distances are true to scale, but very thin cables are drawn wider so they stay visible."
        >
          {legend}
        </p>
        <GestureHints className="flex-1 justify-end" hints={orbitHints()} />
      </div>
    </div>
  );
}

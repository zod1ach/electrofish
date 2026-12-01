/**
 * The route in 3D: the seabed and coast around the route, the cable on the
 * seabed and the corridor coloured by the explorer's chosen quantity, with the
 * chosen point marked.
 *
 * The corridor is metres wide and the route hundreds of kilometres long, so
 * two exaggerations are applied and always printed under the view: heights
 * (vertical) and distances across the cable (the ribbon). Left automatic, the
 * one across the cable follows the zoom. The marker and the cable are drawn at
 * a fixed size on screen, so they read the same at every zoom, and the view
 * stops zooming in where the seabed data (about 1.8 km between soundings)
 * stops holding detail: the close-up shows the cable itself at true scale.
 *
 * Geometry comes from `lib/route-3d-geometry.ts`, which is tested without
 * WebGL; this component only builds three.js objects from it. Loaded lazily:
 * three.js is only fetched when the 3D panel opens.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { Crosshair, Maximize2, ZoomIn } from "lucide-react";
import { Select, toGroup } from "@/components/ui/select";
import { colorRamp, colorSettings, prefersLogColor, valueToT } from "@/components/plot/color";
import { dataExtents } from "@/components/plot/scales";
import { TOKENS, interpolatorFor } from "@/components/plot/theme";
import { makeInitialView } from "@/components/plot/view-reducer";
import { LIGHTS, SCENE, linearColor, reliefColor } from "@/components/run/route-3d-theme";
import { createViewer, disposeObject, type Viewer } from "@/components/run/three-viewer";
import type { PlotData } from "@/components/D3Plot";
import {
  RELIEF_SPACING_KM,
  autoLateral,
  autoVertical,
  capLand,
  extentKm,
  gridIndices,
  linearRamp,
  localFrame,
  overviewMinDistance,
  project,
  ribbonColors,
  ribbonIndices,
  ribbonPositions,
  rightOf,
  routeColumns,
  routePivotHeight,
  spriteScale,
  terrainAt,
  terrainPositions,
  terrainSpacingKm,
  toScene,
  unproject,
  viewLateral,
  type RouteColumn,
  type TerrainGrid,
} from "@/lib/route-3d-geometry";
import { routeAt } from "@/lib/route-field";
import { fmtNum } from "@/lib/plot-ops";
import { GestureHints } from "@/components/ui/gesture-hints";
import { gestureHint, orbitHints } from "@/lib/gesture-hints";
import type { RouteExplorerInfo, RoutePoint } from "@/types/runs";

export interface Route3DProps {
  points: RoutePoint[];
  explorer: RouteExplorerInfo;
  terrain: TerrainGrid | null;
  /** The corridor map being explored (`x` km along the route, `y` m across). */
  corridor: PlotData | null;
  level: "seabed" | "surface";
  distanceM: number;
  /** A pinned point to compare with (m along the route), marked "A". */
  pinnedM?: number | null;
  onPick: (distanceM: number) => void;
  /** Opens the true-scale close-up of the chosen point. */
  onCloseUp?: () => void;
  height?: number;
}

const EXAGGERATIONS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
const FOV = 40;
/** The marker's size on screen. */
const MARKER_PX = 14;
/** The cable's width on screen. */
const CABLE_PX = 2.5;

/** A marker: a coloured disc with a dark ring (and a letter), drawn once onto a small canvas. */
function markerTexture(fill: string, letter?: string): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 2, 0, 2 * Math.PI);
    ctx.fillStyle = TOKENS.abyss;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 10, 0, 2 * Math.PI);
    ctx.fillStyle = fill;
    ctx.fill();
    if (letter) {
      ctx.fillStyle = TOKENS.abyss;
      ctx.font = `600 ${size * 0.42}px "IBM Plex Mono", monospace`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(letter, size / 2, size / 2 + 1);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

interface Marker {
  sprite: THREE.Sprite;
  leader: THREE.Line;
  tick: THREE.Line;
  /** The pinned point, "A". */
  pinned: THREE.Sprite;
}

function setLine(line: THREE.Line, a: [number, number, number], b: [number, number, number]) {
  const position = line.geometry.getAttribute("position") as THREE.BufferAttribute;
  position.setXYZ(0, ...a);
  position.setXYZ(1, ...b);
  position.needsUpdate = true;
  line.geometry.computeBoundingSphere();
}

export default function Route3D({
  points,
  explorer,
  terrain: terrainIn,
  corridor,
  level,
  distanceM,
  pinnedM = null,
  onPick,
  onCloseUp,
  height = 460,
}: Route3DProps) {
  /* Coastal mountains are drawn with their height softly capped, so the
     exaggeration chosen for the seabed cannot turn them into towers. */
  const terrain = useMemo(() => (terrainIn ? capLand(terrainIn) : null), [terrainIn]);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const layersRef = useRef<Record<string, THREE.Object3D | null>>({});
  const markerRef = useRef<Marker | null>(null);
  const cableMaterialRef = useRef<LineMaterial | null>(null);
  /** The route the camera was framed on (per viewer). */
  const framedRef = useRef<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [verticalChoice, setVerticalChoice] = useState("auto");
  const [lateralChoice, setLateralChoice] = useState("auto");
  /** The automatic exaggeration across the cable for the current zoom. */
  const [zoomLateral, setZoomLateral] = useState<number | null>(null);
  const [atLimit, setAtLimit] = useState(false);

  const frame = useMemo(() => localFrame(explorer.route_bbox), [explorer.route_bbox]);

  /** The route at every stored sample, for the cable and for picking. */
  const routeCols = useMemo<RouteColumn[]>(() => {
    const distances = points
      .map((p) => p.distance_m)
      .filter((d): d is number => typeof d === "number" && Number.isFinite(d));
    return routeColumns(points, distances, frame);
  }, [points, frame]);

  /** The route at each column of the corridor map. */
  const corridorCols = useMemo<{ columns: RouteColumn[]; index: number[] }>(() => {
    const xs = (corridor?.x ?? []) as number[];
    const columns = routeColumns(points, xs.map((km) => km * 1000), frame);
    return { columns, index: xs.map((_, i) => i).slice(0, columns.length) };
  }, [corridor, points, frame]);

  const extent = useMemo(() => extentKm(routeCols), [routeCols]);

  const relief = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const row of terrain?.z ?? []) {
      for (const v of row) {
        if (typeof v === "number") {
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
      }
    }
    for (const c of routeCols) {
      if (c.elevationM !== null) {
        lo = Math.min(lo, c.elevationM);
        hi = Math.max(hi, c.elevationM);
      }
    }
    if (!Number.isFinite(lo)) return { lo: -50, hi: 0 };
    return { lo: Math.min(lo, 0), hi: Math.max(hi, 0) };
  }, [terrain, routeCols]);

  /* Exaggerate the water column, not inland mountains: the relief that matters
     is the seabed's range plus a little of the coast. */
  const vertical =
    verticalChoice === "auto"
      ? autoVertical(extent, Math.max(-relief.lo, Math.min(relief.hi, -relief.lo * 0.5), 20))
      : Number(verticalChoice);
  const halfWidth =
    level === "surface"
      ? (explorer.surface_half_width_m ?? explorer.seabed_half_width_m)
      : explorer.seabed_half_width_m;
  const lateral =
    lateralChoice === "auto" ? (zoomLateral ?? autoLateral(extent, halfWidth)) : Number(lateralChoice);
  /** Lift (m, before exaggeration) that keeps the ribbon and cable just off the seabed mesh. */
  const liftM = (extent * 1000 * 0.0002) / vertical;
  const minDistance = useMemo(
    () => overviewMinDistance(terrain ? terrainSpacingKm(frame, terrain) : RELIEF_SPACING_KM, extent),
    [terrain, frame, extent],
  );

  const elevationAt = useCallback(
    (east: number, north: number, fallback: number | null): number => {
      if (terrain) {
        const { lon, lat } = unproject(frame, east, north);
        const z = terrainAt(terrain, lon, lat);
        if (z !== null) return z;
      }
      return fallback ?? 0;
    },
    [terrain, frame],
  );

  /* ── Mount: viewer, lights, the marker ── */
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let viewer: Viewer;
    try {
      viewer = createViewer(host, { background: SCENE.background, fov: FOV });
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
      return;
    }
    viewer.scene.add(new THREE.AmbientLight(0xffffff, LIGHTS.ambient));
    const sun = new THREE.DirectionalLight(0xffffff, LIGHTS.sun);
    sun.position.set(-0.4, 1, 0.3);
    viewer.scene.add(sun);
    viewer.controls.maxPolarAngle = 0.47 * Math.PI;

    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: markerTexture(TOKENS.signal), sizeAttenuation: false, depthTest: false }),
    );
    sprite.renderOrder = 20;
    const pinned = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: markerTexture(TOKENS.ink, "A"), sizeAttenuation: false, depthTest: false }),
    );
    pinned.renderOrder = 18;
    pinned.visible = false;
    const lineOf = (opacity: number) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6), 3));
      const line = new THREE.Line(
        geometry,
        new THREE.LineBasicMaterial({ color: SCENE.marker, transparent: opacity < 1, opacity, depthTest: false }),
      );
      line.renderOrder = 19;
      return line;
    };
    const marker: Marker = { sprite, leader: lineOf(0.7), tick: lineOf(1), pinned };
    marker.sprite.visible = marker.leader.visible = marker.tick.visible = false;
    viewer.scene.add(marker.sprite, marker.leader, marker.tick, marker.pinned);
    markerRef.current = marker;

    const sizeMarker = (_w: number, h: number) => {
      const s = spriteScale(MARKER_PX, h, FOV);
      sprite.scale.set(s, s, 1);
      const p = spriteScale(MARKER_PX + 4, h, FOV);
      pinned.scale.set(p, p, 1);
      cableMaterialRef.current?.resolution.set(viewer.size().width, h);
    };
    viewer.onResize.add(sizeMarker);
    const { height: h0 } = viewer.size();
    if (h0 > 0) sizeMarker(0, h0);

    viewerRef.current = viewer;
    return () => {
      viewer.dispose();
      viewerRef.current = null;
      markerRef.current = null;
      cableMaterialRef.current = null;
      layersRef.current = {};
      framedRef.current = null;
    };
  }, []);

  /** Replace one named layer of the scene, and keep the clipping planes around everything. */
  const setLayer = useCallback((name: string, object: THREE.Object3D | null) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    disposeObject(layersRef.current[name] ?? null);
    layersRef.current[name] = object;
    if (object) viewer.scene.add(object);
    const box = new THREE.Box3();
    for (const layer of Object.values(layersRef.current)) if (layer) box.expandByObject(layer);
    if (!box.isEmpty()) viewer.setBounds(box);
    viewer.invalidate();
  }, []);

  /* ── Terrain and the sea surface ── */
  useEffect(() => {
    if (!viewerRef.current) return;
    if (!terrain || terrain.lons.length < 2 || terrain.lats.length < 2) {
      setLayer("terrain", null);
      setLayer("sea", null);
      return;
    }
    const nx = terrain.lons.length;
    const ny = terrain.lats.length;
    const heights = new Float32Array(nx * ny);
    const colors = new Float32Array(nx * ny * 3);
    for (let r = 0; r < ny; r++) {
      for (let c = 0; c < nx; c++) {
        const z = terrain.z[r]?.[c];
        const zm = typeof z === "number" ? z : 0;
        heights[r * nx + c] = zm;
        colors.set(linearColor(reliefColor(zm, relief.lo, relief.hi)), (r * nx + c) * 3);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(terrainPositions(frame, terrain, vertical), 3));
    geometry.setIndex(new THREE.BufferAttribute(gridIndices(nx, ny, heights), 1));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    setLayer("terrain", new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ vertexColors: true })));

    const sw = project(frame, terrain.lons[0], terrain.lats[0]);
    const ne = project(frame, terrain.lons[nx - 1], terrain.lats[ny - 1]);
    const sea = new THREE.Mesh(
      new THREE.PlaneGeometry(ne.east - sw.east, ne.north - sw.north),
      new THREE.MeshBasicMaterial({
        color: SCENE.sea,
        transparent: true,
        opacity: 0.12,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    sea.rotation.x = -Math.PI / 2;
    sea.position.set((sw.east + ne.east) / 2, 0, -(sw.north + ne.north) / 2);
    sea.renderOrder = 3;
    setLayer("sea", sea);
  }, [terrain, frame, vertical, relief, setLayer]);

  /* ── The cable along the seabed: a line a fixed width on screen, just
     under the ribbon so the corridor's colours stay on top of it ── */
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    if (routeCols.length < 2) {
      setLayer("cable", null);
      return;
    }
    const step = Math.max(1, Math.floor(routeCols.length / 2000));
    const flat: number[] = [];
    routeCols.forEach((c, i) => {
      if (i % step !== 0 && i !== routeCols.length - 1) return;
      const up = elevationAt(c.east, c.north, c.elevationM) + liftM * 0.5;
      flat.push(...toScene(c.east, c.north, up, vertical));
    });
    const geometry = new LineGeometry();
    geometry.setPositions(flat);
    const material = new LineMaterial({ color: SCENE.cable, linewidth: CABLE_PX, worldUnits: false });
    const { width, height: h } = viewer.size();
    material.resolution.set(Math.max(1, width), Math.max(1, h));
    cableMaterialRef.current = material;
    const line = new Line2(geometry, material);
    line.computeLineDistances();
    line.renderOrder = 4;
    setLayer("cable", line);
  }, [routeCols, vertical, liftM, elevationAt, setLayer]);

  /* ── The corridor ribbon, level across the route ── */
  const corridorZ = corridor?.z ?? null;
  const offsets = useMemo(() => ((corridor?.y ?? []) as (number | null)[]).map((v) => Number(v)), [corridor]);
  useEffect(() => {
    if (!viewerRef.current) return;
    const { columns, index } = corridorCols;
    if (!corridor || !corridorZ || columns.length < 2 || offsets.length < 2) {
      setLayer("ribbon", null);
      return;
    }
    // Level across the route at the seabed under the cable, as the model has
    // it; terrain that rises across the route shows the ribbon through it.
    const positions = ribbonPositions(columns, offsets, lateral, vertical, (col) =>
      level === "surface" ? liftM : elevationAt(col.east, col.north, col.elevationM) + liftM,
    );
    // The 2D map's own colour mapping, so log and two-sided colour match it.
    const settings = colorSettings(
      corridor,
      makeInitialView(dataExtents(corridor), { logColor: prefersLogColor(corridor) }),
    );
    const colors = ribbonColors(
      corridorZ,
      index,
      (v) => valueToT(v, settings),
      linearRamp(colorRamp(interpolatorFor(settings.name))),
      linearColor(SCENE.noValue),
    );
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geometry.setIndex(new THREE.BufferAttribute(ribbonIndices(columns.length, offsets.length), 1));
    const ribbon = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    ribbon.renderOrder = 5;
    ribbon.userData.pickable = true;
    // The parts hidden by higher ground, faintly.
    const xray = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.3,
        depthWrite: false,
        depthFunc: THREE.GreaterDepth,
      }),
    );
    xray.renderOrder = 6;
    const group = new THREE.Group();
    group.add(ribbon, xray);
    setLayer("ribbon", group);
  }, [corridor, corridorZ, corridorCols, offsets, lateral, vertical, level, liftM, elevationAt, setLayer]);

  /* ── The chosen point: a marker a fixed size on screen, a leader up through
     the water and a tick across the ribbon ── */
  const at = useMemo(() => routeAt(points, distanceM), [points, distanceM]);
  useEffect(() => {
    const viewer = viewerRef.current;
    const marker = markerRef.current;
    if (!viewer || !marker) return;
    const visible = !!at;
    marker.sprite.visible = marker.leader.visible = marker.tick.visible = visible;
    if (at) {
      const { east, north } = project(frame, at.lon, at.lat);
      const seabed = elevationAt(east, north, at.elevationM);
      const base = seabed + liftM * 2;
      marker.sprite.position.set(...toScene(east, north, base, vertical));
      const top = Math.max(0, seabed) + (extent * 1000 * 0.01) / vertical;
      setLine(marker.leader, toScene(east, north, seabed, vertical), toScene(east, north, top, vertical));
      const right = rightOf(at.frame.bearingDeg);
      const across = (halfWidth * lateral) / 1000;
      setLine(
        marker.tick,
        toScene(east - right.east * across, north - right.north * across, base, vertical),
        toScene(east + right.east * across, north + right.north * across, base, vertical),
      );
    }
    viewer.invalidate();
  }, [at, frame, vertical, extent, liftM, lateral, halfWidth, elevationAt]);

  /* ── The pinned point, "A" ── */
  const pinnedAt = useMemo(() => (pinnedM === null ? null : routeAt(points, pinnedM)), [points, pinnedM]);
  useEffect(() => {
    const viewer = viewerRef.current;
    const marker = markerRef.current;
    if (!viewer || !marker) return;
    marker.pinned.visible = !!pinnedAt;
    if (pinnedAt) {
      const { east, north } = project(frame, pinnedAt.lon, pinnedAt.lat);
      const seabed = elevationAt(east, north, pinnedAt.elevationM);
      marker.pinned.position.set(...toScene(east, north, seabed + liftM * 2, vertical));
    }
    viewer.invalidate();
  }, [pinnedAt, frame, vertical, liftM, elevationAt]);

  /* ── Camera ── */
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    viewer.controls.minDistance = minDistance;
    viewer.controls.maxDistance = 4 * extent;
    viewer.controls.cursor.set(0, (routePivotHeight(routeCols) * vertical) / 1000, 0);
    viewer.controls.maxTargetRadius = 0.75 * extent;
    viewer.invalidate();
  }, [minDistance, extent, routeCols, vertical]);

  const fit = useCallback(
    (focus: "route" | "point") => {
      const viewer = viewerRef.current;
      if (!viewer || routeCols.length === 0) return;
      let target: THREE.Vector3;
      let distance: number;
      let direction: THREE.Vector3;
      if (focus === "point" && at) {
        const { east, north } = project(frame, at.lon, at.lat);
        const seabed = elevationAt(east, north, at.elevationM);
        target = new THREE.Vector3(...toScene(east, north, seabed, vertical));
        distance = Math.max(1.5 * minDistance, 0.06 * extent);
        // From behind the point, looking along the route.
        const h = (at.frame.bearingDeg * Math.PI) / 180;
        direction = new THREE.Vector3(-Math.sin(h), 0.55, Math.cos(h)).normalize();
      } else {
        let e = 0;
        let n = 0;
        for (const c of routeCols) {
          e += c.east;
          n += c.north;
        }
        target = new THREE.Vector3(
          ...toScene(e / routeCols.length, n / routeCols.length, routePivotHeight(routeCols), vertical),
        );
        distance = extent * 1.15;
        direction = new THREE.Vector3(0.45, 0.62, 0.65).normalize();
      }
      viewer.camera.position.copy(target.clone().add(direction.multiplyScalar(distance)));
      viewer.controls.target.copy(target);
      viewer.controls.update();
      viewer.invalidate();
      if (lateralChoice === "auto") setZoomLateral(viewLateral(distance, FOV, extent, halfWidth));
    },
    [routeCols, at, frame, vertical, extent, minDistance, elevationAt, lateralChoice, halfWidth],
  );

  /* Frame the whole route once per viewer, when the route first arrives. */
  useEffect(() => {
    const key = explorer.route_bbox.join(",");
    if (!viewerRef.current || framedRef.current === key || routeCols.length === 0) return;
    framedRef.current = key;
    fit("route");
  }, [explorer.route_bbox, routeCols, fit]);

  /* Automatic "Across" follows the zoom, settled a moment after it stops; the
     legend says when the view is as close as the seabed data allows. */
  const zoomStateRef = useRef({ lateralChoice, extent, halfWidth, minDistance, atLimit: false });
  useEffect(() => {
    Object.assign(zoomStateRef.current, { lateralChoice, extent, halfWidth, minDistance });
  }, [lateralChoice, extent, halfWidth, minDistance]);
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    let timer = 0;
    const distance = () => viewer.camera.position.distanceTo(viewer.controls.target);
    const onChange = () => {
      const state = zoomStateRef.current;
      const limit = distance() <= state.minDistance * 1.05;
      if (limit !== state.atLimit) {
        state.atLimit = limit;
        setAtLimit(limit);
      }
    };
    const onEnd = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const state = zoomStateRef.current;
        if (state.lateralChoice !== "auto") return;
        const next = viewLateral(distance(), FOV, state.extent, state.halfWidth);
        setZoomLateral((prev) => (prev === next ? prev : next));
      }, 150);
    };
    viewer.controls.addEventListener("change", onChange);
    viewer.controls.addEventListener("end", onEnd);
    return () => {
      window.clearTimeout(timer);
      viewer.controls.removeEventListener("change", onChange);
      viewer.controls.removeEventListener("end", onEnd);
    };
  }, []);

  /* ── Click the route or the corridor to choose a point; double-click for the close-up ── */
  const onPickRef = useRef(onPick);
  const onCloseUpRef = useRef(onCloseUp);
  useEffect(() => {
    onPickRef.current = onPick;
    onCloseUpRef.current = onCloseUp;
  }, [onPick, onCloseUp]);
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const el = viewer.renderer.domElement;
    let down: { x: number; y: number } | null = null;
    const pickAt = (e: MouseEvent): boolean => {
      const rect = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, viewer.camera);
      const ribbon = layersRef.current.ribbon?.children[0] ?? null;
      const targets = [ribbon, layersRef.current.terrain].filter((o): o is THREE.Object3D => !!o);
      const hit = ray.intersectObjects(targets, false)[0];
      if (!hit || routeCols.length === 0) return false;
      let best = routeCols[0];
      let bestD = Infinity;
      for (const c of routeCols) {
        const d = Math.hypot(c.east - hit.point.x, -c.north - hit.point.z);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      // A click on open seabed far from the route chooses nothing.
      if (bestD > Math.max(extent * 0.05, 2 * minDistance * 0.1)) return false;
      onPickRef.current(best.distanceM);
      return true;
    };
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      down = null;
      pickAt(e);
    };
    const onDouble = (e: MouseEvent) => {
      if (pickAt(e)) onCloseUpRef.current?.();
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("dblclick", onDouble);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("dblclick", onDouble);
    };
  }, [routeCols, extent, minDistance]);

  const choices = useMemo(
    () => [
      { value: "auto", label: "Automatic" },
      ...EXAGGERATIONS.map((v) => ({ value: String(v), label: `×${v.toLocaleString()}` })),
    ],
    [],
  );

  const resolution = `${fmtNum(RELIEF_SPACING_KM, 2)} km`;
  const scales = `Heights ×${fmtNum(vertical, 4)}, across the cable ×${fmtNum(lateral, 4)}${
    lateralChoice === "auto" ? ", following the zoom" : ""
  }`;

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex h-11 min-w-0 items-center gap-2 border-b border-rule px-3">
        <span className="ui-meta shrink-0">Heights</span>
        <Select
          id="route-3d-vertical"
          size="sm"
          className="w-28 shrink-0"
          aria-label="Vertical exaggeration"
          tip="Stretch heights so the seabed relief shows. Automatic sets it from the route length and the seabed depths."
          value={verticalChoice}
          onValueChange={setVerticalChoice}
          groups={toGroup(choices)}
        />
        <span className="ui-meta shrink-0">Across</span>
        <Select
          id="route-3d-lateral"
          size="sm"
          className="w-28 shrink-0"
          aria-label="Exaggeration across the cable"
          tip="Widen the disturbed band so it shows at this zoom. Automatic follows the zoom as you move in and out."
          value={lateralChoice}
          onValueChange={(v) => {
            setLateralChoice(v);
            setZoomLateral(null);
          }}
          groups={toGroup(choices)}
        />
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            className="ui-icon-btn"
            onClick={() => fit("point")}
            aria-label="Go to the chosen point"
            title="Go to the chosen point"
            data-tip="Move the camera to the point chosen in the explorer."
          >
            <Crosshair className="h-4 w-4" aria-hidden />
          </button>
          <button
            type="button"
            className="ui-icon-btn"
            onClick={() => fit("route")}
            aria-label="Show the whole route"
            title="Show the whole route"
            data-tip="Move the camera back so the whole route fits the view."
          >
            <Maximize2 className="h-4 w-4" aria-hidden />
          </button>
          {onCloseUp && (
            <button
              type="button"
              className="ui-icon-btn"
              onClick={onCloseUp}
              aria-label="Close-up of the chosen point"
              title="Close-up of the chosen point"
              data-tip="Open the true-scale close-up of the cable and its field at the chosen point."
            >
              <ZoomIn className="h-4 w-4" aria-hidden />
            </button>
          )}
        </div>
      </div>
      <div ref={hostRef} className="relative w-full overflow-hidden bg-panel" style={{ height }}>
        {failed && (
          <div className="flex h-full items-center justify-center px-6 text-center">
            <p className="ui-help max-w-[44ch]">{failed}</p>
          </div>
        )}
      </div>
      <div className="flex h-8 shrink-0 items-center gap-6 border-t border-rule bg-sunken px-3">
        <p
          className="min-w-0 max-w-[45%] shrink-0 truncate text-label text-ink-2"
          title={scales}
          data-tip="How much heights and the width across the cable are stretched in this view, so they can be seen."
        >
          {scales}
        </p>
        {atLimit ? (
          <GestureHints
            className="flex-1 justify-end"
            note={`Closest view for the ${resolution} seabed data`}
            hints={[gestureHint("Double-click", "True-scale close-up", 1)]}
          />
        ) : (
          <GestureHints className="flex-1 justify-end" hints={orbitHints("Choose a point")} />
        )}
      </div>
    </div>
  );
}

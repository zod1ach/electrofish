/**
 * A three.js view that draws on demand: renderer, scene, camera, orbit
 * controls and an HTML label layer, shared by the route's 3D views.
 *
 * Frames are drawn only when something changed — a call to `invalidate()`, or
 * while the controls move or glide to a stop after a drag — so an idle view
 * costs nothing. The clipping planes follow the camera on every frame, so
 * zooming in or out never cuts the scene. Nothing is drawn while the view is
 * hidden (zero width); it catches up when shown.
 */

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { clipRange } from "@/lib/route-3d-geometry";

export interface Viewer {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  /** Draw a frame soon. */
  invalidate: () => void;
  /** Run before every frame, after the camera moved: keep sizes constant on screen, place labels. */
  beforeRender: Set<() => void>;
  /** Run after the canvas is resized. */
  onResize: Set<(width: number, height: number) => void>;
  /** The scene's extent: the clipping planes keep all of it in view. */
  setBounds: (box: THREE.Box3) => void;
  /** Canvas size in CSS pixels. */
  size: () => { width: number; height: number };
  dispose: () => void;
}

export interface ViewerOptions {
  background: number;
  /** Vertical field of view, degrees. */
  fov?: number;
}

/** Thrown when the browser or its graphics driver offers no WebGL. */
export class WebGLUnavailable extends Error {}

/** Remove an object and free its GPU memory (geometries, materials, textures). */
export function disposeObject(object: THREE.Object3D | null): void {
  if (!object) return;
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    mesh.geometry?.dispose();
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    const materials = Array.isArray(material) ? material : material ? [material] : [];
    for (const m of materials) {
      (m as THREE.MeshBasicMaterial).map?.dispose();
      m.dispose();
    }
    if (child instanceof THREE.Object3D && "element" in child) {
      (child as unknown as { element: HTMLElement }).element.remove();
    }
  });
  object.removeFromParent();
}

export function createViewer(host: HTMLElement, { background, fov = 40 }: ViewerOptions): Viewer {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  } catch {
    throw new WebGLUnavailable("3D needs WebGL, which this browser or graphics driver does not provide.");
  }
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setClearColor(background, 1);
  renderer.domElement.style.display = "block";
  host.appendChild(renderer.domElement);

  const labels = new CSS2DRenderer();
  labels.domElement.style.position = "absolute";
  labels.domElement.style.inset = "0";
  labels.domElement.style.pointerEvents = "none";
  host.appendChild(labels.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(fov, 1, 0.01, 1e5);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.12;
  controls.zoomToCursor = true;
  controls.screenSpacePanning = true;

  const bounds = new THREE.Box3();
  const beforeRender = new Set<() => void>();
  const onResize = new Set<(width: number, height: number) => void>();
  let width = 0;
  let height = 0;
  let frame = 0;
  let disposed = false;

  const updateClip = () => {
    if (bounds.isEmpty()) return;
    const { near, far } = clipRange(
      camera.position.toArray() as [number, number, number],
      controls.target.toArray() as [number, number, number],
      { min: bounds.min.toArray() as [number, number, number], max: bounds.max.toArray() as [number, number, number] },
    );
    if (Math.abs(camera.near - near) > near * 1e-3 || Math.abs(camera.far - far) > far * 1e-3) {
      camera.near = near;
      camera.far = far;
      camera.updateProjectionMatrix();
    }
  };

  const tick = () => {
    frame = 0;
    if (disposed || width === 0 || height === 0) return;
    // While the controls glide after a drag, update() moves the camera and
    // fires "change", which schedules the next frame.
    controls.update();
    updateClip();
    for (const fn of beforeRender) fn();
    renderer.render(scene, camera);
    labels.render(scene, camera);
  };
  const invalidate = () => {
    if (!frame && !disposed) frame = requestAnimationFrame(tick);
  };
  controls.addEventListener("change", invalidate);

  const resize = () => {
    width = host.clientWidth;
    height = host.clientHeight;
    if (width === 0 || height === 0) return;
    renderer.setSize(width, height, false);
    renderer.domElement.style.width = `${width}px`;
    renderer.domElement.style.height = `${height}px`;
    labels.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    for (const fn of onResize) fn(width, height);
    invalidate();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();

  const lost = (event: Event) => {
    event.preventDefault();
  };
  renderer.domElement.addEventListener("webglcontextlost", lost);

  return {
    renderer,
    scene,
    camera,
    controls,
    invalidate,
    beforeRender,
    onResize,
    setBounds: (box) => {
      bounds.copy(box);
      invalidate();
    },
    size: () => ({ width, height }),
    dispose: () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      controls.removeEventListener("change", invalidate);
      controls.dispose();
      for (const child of [...scene.children]) disposeObject(child);
      renderer.domElement.removeEventListener("webglcontextlost", lost);
      renderer.dispose();
      renderer.domElement.remove();
      labels.domElement.remove();
    },
  };
}

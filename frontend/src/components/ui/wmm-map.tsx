import { useRef, useEffect, useState, useImperativeHandle, forwardRef } from "react";
import maplibregl from "maplibre-gl";
import { removeMapWhenSafe } from "@/lib/map-teardown";
import "maplibre-gl/dist/maplibre-gl.css";
import { Eraser, KeyRound, Map as MapIcon, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { GestureHints } from "@/components/ui/gesture-hints";
import { gestureHint, type HintLine } from "@/lib/gesture-hints";
import { getMaptilerKey, hasMaptilerKey, mapLoadProblem } from "@/lib/maptiler-key";
import { MapKeySettings } from "@/components/ui/map-key-settings";

function buildStyles(key: string) {
  return {
    dark: `https://api.maptiler.com/maps/dataviz-dark/style.json?key=${key}`,
    satellite: `https://api.maptiler.com/maps/hybrid/style.json?key=${key}`,
    terrain: `https://api.maptiler.com/maps/outdoor-v2/style.json?key=${key}`,
  };
}

type MapStyle = keyof ReturnType<typeof buildStyles>;

const STYLE_LABELS: Record<MapStyle, string> = { dark: "Dark", terrain: "Terrain", satellite: "Satellite" };

/** Hover help for the basemap choices. */
const STYLE_TIPS: Record<MapStyle, string> = {
  dark: "Show a plain dark basemap, so the drawn area or route stands out",
  terrain: "Show an outdoor basemap with relief shading and contours",
  satellite: "Show satellite imagery with place names over it",
};

/* Marker and drawing colours. MapLibre takes plain CSS colours, so these
 * mirror the design tokens in tailwind.config.js (signal, good, caution,
 * info, abyss) rather than using Tailwind classes. */
const MAP_COLOURS = {
  signal: "#CCFF00", // drawn area, route line, the DC pin
  waypoint: "#3DDC97", // good — a waypoint the user placed
  sample: "#F2B23C", // caution — an interpolated sample point
  hover: "#4FC3F7", // info — the marker under the pointer
  ring: "#0A0E10", // abyss — the dark ring around every marker
} as const;

/**
 * Beyond this many waypoints (an imported route) the points are drawn as one
 * map layer instead of a draggable marker each, which would slow the map.
 */
export const MARKER_LIMIT = 200;

export interface BBox {
  lonMin: number; lonMax: number; latMin: number; latMax: number;
}

export interface LinePoint {
  lng: number; lat: number;
}

export interface WMMMapHandle {
  clearDrawing: () => void;
  showInterpolatedPoints: (points: LinePoint[]) => void;
  clearInterpolatedPoints: () => void;
  drawBBox: (bbox: BBox) => void;
  placePin: (point: LinePoint) => void;
  setMarkersEnabled: (enabled: boolean) => void;
  /** Replace the route's waypoints (an imported route) and fit the map to it. */
  setLine: (points: LinePoint[]) => void;
}

interface WMMMapProps {
  mode: "grid" | "line" | "pin";
  onBBoxChange?: (bbox: BBox) => void;
  onLineChange?: (points: LinePoint[]) => void;
  onPinChange?: (point: LinePoint) => void;
  onClear?: () => void;
  onWaypointDragStart?: () => void;
  /** Whether the basemap can show: false without a map key, or when it fails to load. */
  onAvailabilityChange?: (available: boolean) => void;
  /** What still works without a map key, said in the "Map key needed" panel. */
  keyMissingHelp?: string;
  initialBBox?: BBox;
  initialLine?: LinePoint[];
  initialPin?: LinePoint;
  disabled?: boolean;
  className?: string;
}

export const WMMMap = forwardRef<WMMMapHandle, WMMMapProps>(function WMMMap({
  mode, onBBoxChange, onLineChange, onPinChange, onClear, onWaypointDragStart, onAvailabilityChange, keyMissingHelp,
  initialBBox, initialLine, initialPin, disabled = false, className,
}, ref) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [style, setStyle] = useState<MapStyle>("dark");
  const [mouseCoords, setMouseCoords] = useState<{ lng: number; lat: number } | null>(null);
  const [keyMissing] = useState(() => !hasMaptilerKey());
  // Read when the map is made, not when this module loads: a key saved in the
  // Map key dialog must reach the style URLs (the dialog also reloads).
  const [styles] = useState(() => buildStyles(getMaptilerKey()));
  /** Why the basemap is not showing (rejected key, offline), or null. */
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [keySettingsOpen, setKeySettingsOpen] = useState(false);

  // Drawing refs
  const drawingBox = useRef(false);
  const boxStart = useRef<maplibregl.LngLat | null>(null);
  const boxSourceAdded = useRef(false);
  const linePoints = useRef<LinePoint[]>(initialLine ?? []);
  const waypointMarkers = useRef<maplibregl.Marker[]>([]);
  const interpMarkers = useRef<maplibregl.Marker[]>([]);
  const lineSourceAdded = useRef(false);
  const pinMarkerRef = useRef<maplibregl.Marker | null>(null);
  /** The drawn area, kept so a basemap change can draw it again. */
  const lastBBox = useRef<BBox | null>(null);
  /** The first style has loaded: layers can be added. */
  const loadedRef = useRef(false);

  /* Tell the form whether the map can show, so it can list the route instead. */
  const available = !keyMissing && !loadProblem;
  useEffect(() => {
    onAvailabilityChange?.(available);
  }, [available, onAvailabilityChange]);

  // ── Init map ──
  useEffect(() => {
    if (!containerRef.current) return;
    if (keyMissing) return; // Map cannot load without a Maptiler key
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: styles[style],
      center: [0, 50],
      zoom: 3,
      attributionControl: false,
    });
    map.addControl(new maplibregl.NavigationControl(), "top-left");
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
    /* Hover help on MapLibre's own zoom and compass buttons. */
    const navTips: [string, string][] = [
      [".maplibregl-ctrl-zoom-in", "Zoom the map in one step. Scrolling over the map zooms too."],
      [".maplibregl-ctrl-zoom-out", "Zoom the map out one step. Scrolling over the map zooms too."],
      [".maplibregl-ctrl-compass", "Turn the map back so north is up. Drag it to rotate or tilt the map."],
    ];
    navTips.forEach(([selector, tip]) => map.getContainer().querySelector(selector)?.setAttribute("data-tip", tip));
    mapRef.current = map;

    map.on("mousemove", (e) => {
      setMouseCoords({ lng: e.lngLat.lng, lat: e.lngLat.lat });
    });
    map.on("mouseout", () => setMouseCoords(null));

    let loaded = false;
    map.on("error", (e) => {
      const problem = mapLoadProblem(e.error, !loaded);
      if (problem) setLoadProblem(problem);
    });

    map.on("load", () => {
      loaded = true;
      loadedRef.current = true;
      setLoadProblem(null);
      if (mode === "grid" && initialBBox) {
        addBoxToMap(map, initialBBox);
        zoomToBBox(map, initialBBox);
      }
      if (mode === "line" && linePoints.current.length) {
        drawWaypoints(map);
        updateLineOnMap(map);
        zoomToPoints(map, linePoints.current);
      }
      if (mode === "pin" && initialPin) {
        placePin(map, initialPin);
        map.flyTo({ center: [initialPin.lng, initialPin.lat], zoom: 6, duration: 1000 });
      }
    });

    /* A basemap change drops the drawn layers: draw them again. */
    map.on("style.load", () => {
      if (!loaded) return;
      boxSourceAdded.current = false;
      lineSourceAdded.current = false;
      if (lastBBox.current) addBoxToMap(map, lastBBox.current);
      if (mode === "line") {
        drawWaypoints(map);
        updateLineOnMap(map);
      }
    });

    return () => {
      waypointMarkers.current.forEach((m) => m.remove());
      interpMarkers.current.forEach((m) => m.remove());
      pinMarkerRef.current?.remove();
      waypointMarkers.current = [];
      interpMarkers.current = [];
      removeMapWhenSafe(map);
      mapRef.current = null;
      loadedRef.current = false;
      boxSourceAdded.current = false;
      lineSourceAdded.current = false;
    };
    // Creates and destroys the MapLibre instance: it must run exactly once.
    // The `initial*` props are read as seed values, and later changes reach
    // the map through the imperative handle, not by rebuilding it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Style changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setStyle(styles[style]);
  }, [style, styles]);

  // ── Grid mode ──
  useEffect(() => {
    const map = mapRef.current;
    if (!map || mode !== "grid" || disabled) return;

    const onDown = (e: maplibregl.MapMouseEvent) => {
      drawingBox.current = true;
      boxStart.current = e.lngLat;
      map.getCanvas().style.cursor = "crosshair";
    };
    const onMove = (e: maplibregl.MapMouseEvent) => {
      if (!drawingBox.current || !boxStart.current) return;
      addBoxToMap(map, makeBBox(boxStart.current, e.lngLat));
    };
    const onUp = (e: maplibregl.MapMouseEvent) => {
      if (!drawingBox.current || !boxStart.current) return;
      drawingBox.current = false;
      map.getCanvas().style.cursor = "";
      const bbox = makeBBox(boxStart.current, e.lngLat);
      addBoxToMap(map, bbox);
      onBBoxChange?.(bbox);
      boxStart.current = null;
    };

    map.on("mousedown", onDown);
    map.on("mousemove", onMove);
    map.on("mouseup", onUp);
    map.dragPan.disable();

    return () => {
      map.off("mousedown", onDown);
      map.off("mousemove", onMove);
      map.off("mouseup", onUp);
      map.dragPan.enable();
    };
  }, [mode, disabled, onBBoxChange]);

  // ── Line mode ──
  useEffect(() => {
    const map = mapRef.current;
    if (!map || mode !== "line" || disabled) return;

    const onClick = (e: maplibregl.MapMouseEvent) => {
      const pt: LinePoint = { lng: e.lngLat.lng, lat: e.lngLat.lat };
      linePoints.current = [...linePoints.current, pt];
      if (linePoints.current.length > MARKER_LIMIT) drawWaypoints(map);
      else addWaypointMarker(map, pt);
      updateLineOnMap(map);
      onLineChange?.([...linePoints.current]);
    };

    map.on("click", onClick);
    map.getCanvas().style.cursor = "crosshair";
    return () => { map.off("click", onClick); map.getCanvas().style.cursor = ""; };
    // `addWaypointMarker` and `drawWaypoints` are plain function declarations
    // in this component, so they are new identities every render; tracking
    // them would re-register the click handler continuously. They only touch
    // refs and the map passed in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, disabled, onLineChange]);

  // ── Pin mode: click to place single pin ──
  useEffect(() => {
    const map = mapRef.current;
    if (!map || mode !== "pin" || disabled) return;

    const onClick = (e: maplibregl.MapMouseEvent) => {
      const pt: LinePoint = { lng: e.lngLat.lng, lat: e.lngLat.lat };
      placePin(map, pt);
      onPinChange?.(pt);
    };

    map.on("click", onClick);
    map.getCanvas().style.cursor = "crosshair";
    return () => { map.off("click", onClick); map.getCanvas().style.cursor = ""; };
  }, [mode, disabled, onPinChange]);

  // ── Imperative handle ──
  useImperativeHandle(ref, () => ({
    clearDrawing: () => clearAll(),
    showInterpolatedPoints: (pts) => showInterpDots(pts),
    drawBBox: (b: BBox) => {
      const map = mapRef.current;
      if (!map) return;
      addBoxToMap(map, b);
      zoomToBBox(map, b);
    },
    placePin: (pt: LinePoint) => {
      const map = mapRef.current;
      if (!map) return;
      placePin(map, pt);
      map.flyTo({ center: [pt.lng, pt.lat], zoom: 6, duration: 1000 });
    },
    clearInterpolatedPoints: () => clearInterpDots(),
    setMarkersEnabled: (enabled: boolean) => {
      waypointMarkers.current.forEach((m) => {
        m.setDraggable(enabled);
        const el = m.getElement();
        el.style.setProperty("cursor", enabled ? "pointer" : "default", "important");
        if (enabled) {
          el.onmouseenter = () => { el.style.background = MAP_COLOURS.hover; el.style.setProperty("cursor", "grab", "important"); };
          el.onmouseleave = () => { el.style.background = MAP_COLOURS.waypoint; el.style.setProperty("cursor", "pointer", "important"); };
        } else {
          el.onmouseenter = null;
          el.onmouseleave = null;
        }
      });
    },
    setLine: (pts: LinePoint[]) => {
      linePoints.current = pts.map((p) => ({ lng: p.lng, lat: p.lat }));
      const map = mapRef.current;
      clearInterpDots();
      // Before the map has loaded, the load handler draws the route.
      if (!map || !loadedRef.current) return;
      drawWaypoints(map);
      if (linePoints.current.length >= 2) updateLineOnMap(map);
      else removeLine(map);
      zoomToPoints(map, linePoints.current);
    },
  }));

  // ── Helpers ──
  function placePin(map: maplibregl.Map, pt: LinePoint) {
    // Remove previous pin
    pinMarkerRef.current?.remove();
    const el = document.createElement("div");
    Object.assign(el.style, { width: "14px", height: "14px", borderRadius: "50%", background: MAP_COLOURS.signal, border: `3px solid ${MAP_COLOURS.ring}` });
    el.style.setProperty("cursor", "pointer", "important");
    pinMarkerRef.current = new maplibregl.Marker({ element: el }).setLngLat([pt.lng, pt.lat]).addTo(map);
  }

  function makeBBox(a: maplibregl.LngLat, b: maplibregl.LngLat): BBox {
    return {
      lonMin: Math.min(a.lng, b.lng), lonMax: Math.max(a.lng, b.lng),
      latMin: Math.min(a.lat, b.lat), latMax: Math.max(a.lat, b.lat),
    };
  }

  function zoomToBBox(map: maplibregl.Map, bbox: BBox) {
    map.fitBounds([[bbox.lonMin, bbox.latMin], [bbox.lonMax, bbox.latMax]], { padding: 60, duration: 1000 });
  }

  function zoomToPoints(map: maplibregl.Map, pts: LinePoint[]) {
    if (!pts.length) return;
    const bounds = new maplibregl.LngLatBounds();
    pts.forEach((p) => bounds.extend([p.lng, p.lat]));
    map.fitBounds(bounds, { padding: 60, duration: 1000 });
  }

  function addBoxToMap(map: maplibregl.Map, bbox: BBox) {
    lastBBox.current = bbox;
    const coords: [number, number][] = [
      [bbox.lonMin, bbox.latMin], [bbox.lonMax, bbox.latMin],
      [bbox.lonMax, bbox.latMax], [bbox.lonMin, bbox.latMax], [bbox.lonMin, bbox.latMin],
    ];
    const geojson: GeoJSON.Feature = { type: "Feature", geometry: { type: "Polygon", coordinates: [coords] }, properties: {} };

    if (boxSourceAdded.current && map.getSource("bbox")) {
      (map.getSource("bbox") as maplibregl.GeoJSONSource).setData(geojson);
    } else {
      if (map.getSource("bbox")) map.removeSource("bbox");
      map.addSource("bbox", { type: "geojson", data: geojson });
      map.addLayer({ id: "bbox-fill", type: "fill", source: "bbox", paint: { "fill-color": MAP_COLOURS.signal, "fill-opacity": 0.1 } });
      map.addLayer({ id: "bbox-line", type: "line", source: "bbox", paint: { "line-color": MAP_COLOURS.signal, "line-width": 2 } });
      boxSourceAdded.current = true;
    }
  }

  function addWaypointMarker(map: maplibregl.Map, pt: LinePoint) {
    const el = document.createElement("div");
    Object.assign(el.style, { width: "20px", height: "20px", borderRadius: "50%", background: MAP_COLOURS.waypoint, border: `3px solid ${MAP_COLOURS.ring}`, transition: "background 0.15s", zIndex: "10" });
    el.style.setProperty("cursor", disabled ? "default" : "pointer", "important");

    const marker = new maplibregl.Marker({ element: el, draggable: !disabled }).setLngLat([pt.lng, pt.lat]).addTo(map);

    if (!disabled) {
      el.addEventListener("mouseenter", () => {
        el.style.background = MAP_COLOURS.hover;
        el.style.setProperty("cursor", "grab", "important");
      });
      el.addEventListener("mouseleave", () => {
        el.style.background = MAP_COLOURS.waypoint;
        el.style.setProperty("cursor", "pointer", "important");
      });
    }

    let dragStartFired = false;

    const updatePos = () => {
      const pos = marker.getLngLat();
      const markerIdx = waypointMarkers.current.indexOf(marker);
      if (markerIdx >= 0) {
        linePoints.current[markerIdx] = { lng: pos.lng, lat: pos.lat };
      }
      updateLineOnMap(map);
    };

    marker.on("dragstart", () => {
      if (!dragStartFired && interpMarkers.current.length > 0) {
        dragStartFired = true;
        // Clear old interpolated points — they're now invalid
        clearInterpDots();
        onWaypointDragStart?.();
      }
    });

    marker.on("drag", updatePos);
    marker.on("dragend", () => {
      dragStartFired = false;
      updatePos();
      onLineChange?.([...linePoints.current]);
    });

    waypointMarkers.current.push(marker);
  }

  function updateLineOnMap(map: maplibregl.Map) {
    if (linePoints.current.length < 2) return;
    const coords: [number, number][] = linePoints.current.map((p) => [p.lng, p.lat]);
    const geojson: GeoJSON.Feature = { type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: {} };

    if (lineSourceAdded.current && map.getSource("line")) {
      (map.getSource("line") as maplibregl.GeoJSONSource).setData(geojson);
    } else {
      if (map.getSource("line")) map.removeSource("line");
      map.addSource("line", { type: "geojson", data: geojson });
      map.addLayer({ id: "line-layer", type: "line", source: "line", paint: { "line-color": MAP_COLOURS.signal, "line-width": 2.5 } });
      lineSourceAdded.current = true;
    }
  }

  function removeLine(map: maplibregl.Map) {
    if (map.getLayer("line-layer")) map.removeLayer("line-layer");
    if (map.getSource("line")) map.removeSource("line");
    lineSourceAdded.current = false;
  }

  /**
   * The waypoints: a draggable marker each, or — past `MARKER_LIMIT`, an
   * imported route — one circle layer, which stays fast however long the
   * route is.
   */
  function drawWaypoints(map: maplibregl.Map) {
    waypointMarkers.current.forEach((m) => m.remove());
    waypointMarkers.current = [];
    if (linePoints.current.length > MARKER_LIMIT) {
      updateVertexLayer(map);
      return;
    }
    removeVertexLayer(map);
    linePoints.current.forEach((pt) => addWaypointMarker(map, pt));
  }

  function updateVertexLayer(map: maplibregl.Map) {
    if (linePoints.current.length <= MARKER_LIMIT) {
      removeVertexLayer(map);
      return;
    }
    const data: GeoJSON.FeatureCollection = {
      type: "FeatureCollection",
      features: linePoints.current.map((p) => ({ type: "Feature", geometry: { type: "Point", coordinates: [p.lng, p.lat] }, properties: {} })),
    };
    const source = map.getSource("route-vertices") as maplibregl.GeoJSONSource | undefined;
    if (source) {
      source.setData(data);
      return;
    }
    map.addSource("route-vertices", { type: "geojson", data });
    map.addLayer({
      id: "route-vertices",
      type: "circle",
      source: "route-vertices",
      paint: {
        "circle-radius": 3,
        "circle-color": MAP_COLOURS.waypoint,
        "circle-stroke-color": MAP_COLOURS.ring,
        "circle-stroke-width": 1,
      },
    });
  }

  function removeVertexLayer(map: maplibregl.Map) {
    if (map.getLayer("route-vertices")) map.removeLayer("route-vertices");
    if (map.getSource("route-vertices")) map.removeSource("route-vertices");
  }

  function showInterpDots(pts: LinePoint[]) {
    const map = mapRef.current;
    if (!map) return;
    clearInterpDots();
    pts.forEach((pt) => {
      const el = document.createElement("div");
      Object.assign(el.style, { width: "14px", height: "14px", borderRadius: "50%", background: MAP_COLOURS.sample, border: `2px solid ${MAP_COLOURS.ring}`, transition: "background 0.15s", zIndex: "5" });
      el.style.setProperty("cursor", disabled ? "default" : "pointer", "important");

      const marker = new maplibregl.Marker({ element: el, draggable: !disabled }).setLngLat([pt.lng, pt.lat]).addTo(map);

      if (!disabled) {
        el.addEventListener("mouseenter", () => {
          el.style.background = MAP_COLOURS.hover;
          el.style.setProperty("cursor", "grab", "important");
        });
        el.addEventListener("mouseleave", () => {
          el.style.background = MAP_COLOURS.sample;
          el.style.setProperty("cursor", "pointer", "important");
        });
      }

      marker.on("drag", () => {
        updateFullLine(map);
      });

      marker.on("dragend", () => {
        updateFullLine(map);
      });

      interpMarkers.current.push(marker);
    });
  }

  /** Rebuild line from all markers (waypoints + interp) in order along the path */
  function updateFullLine(map: maplibregl.Map) {
    // Collect all positions: the waypoints (kept in step with their markers
    // while dragged; a long imported route has no markers) and the samples.
    const allPoints: { lng: number; lat: number; fromWaypoint: boolean; origIdx: number }[] = [];

    linePoints.current.forEach((pos, i) => {
      allPoints.push({ lng: pos.lng, lat: pos.lat, fromWaypoint: true, origIdx: i });
    });

    interpMarkers.current.forEach((m) => {
      const pos = m.getLngLat();
      allPoints.push({ lng: pos.lng, lat: pos.lat, fromWaypoint: false, origIdx: -1 });
    });

    if (allPoints.length < 2) return;

    // Sort by proximity to the original waypoint path
    // Use the waypoint order as anchors, insert interp points between them
    const wpPositions = linePoints.current;
    const ordered: { lng: number; lat: number }[] = [];

    // For each segment between consecutive waypoints, collect interp points in that segment
    for (let i = 0; i < wpPositions.length; i++) {
      ordered.push({ lng: wpPositions[i].lng, lat: wpPositions[i].lat });

      if (i < wpPositions.length - 1) {
        const segStart = wpPositions[i];
        const segEnd = wpPositions[i + 1];
        const segLen = Math.sqrt((segEnd.lng - segStart.lng) ** 2 + (segEnd.lat - segStart.lat) ** 2);

        // Find interp points closest to this segment
        const interpInSeg = interpMarkers.current
          .map((m) => {
            const pos = m.getLngLat();
            // Project onto segment to get parameter t
            const dx = segEnd.lng - segStart.lng;
            const dy = segEnd.lat - segStart.lat;
            const t = segLen > 0 ? ((pos.lng - segStart.lng) * dx + (pos.lat - segStart.lat) * dy) / (segLen * segLen) : 0;
            return { lng: pos.lng, lat: pos.lat, t };
          })
          .filter((p) => p.t > 0.01 && p.t < 0.99) // Only points within this segment
          .sort((a, b) => a.t - b.t);

        interpInSeg.forEach((p) => ordered.push({ lng: p.lng, lat: p.lat }));
      }
    }

    const coords: [number, number][] = ordered.map((p) => [p.lng, p.lat]);
    const geojson: GeoJSON.Feature = { type: "Feature", geometry: { type: "LineString", coordinates: coords }, properties: {} };

    if (lineSourceAdded.current && map.getSource("line")) {
      (map.getSource("line") as maplibregl.GeoJSONSource).setData(geojson);
    } else {
      if (map.getSource("line")) map.removeSource("line");
      map.addSource("line", { type: "geojson", data: geojson });
      map.addLayer({ id: "line-layer", type: "line", source: "line", paint: { "line-color": MAP_COLOURS.signal, "line-width": 2.5 } });
      lineSourceAdded.current = true;
    }
  }

  function clearInterpDots() {
    interpMarkers.current.forEach((m) => m.remove());
    interpMarkers.current = [];
  }

  function clearAll() {
    const map = mapRef.current;
    if (!map) return;
    if (map.getLayer("bbox-fill")) map.removeLayer("bbox-fill");
    if (map.getLayer("bbox-line")) map.removeLayer("bbox-line");
    if (map.getSource("bbox")) map.removeSource("bbox");
    boxSourceAdded.current = false;
    if (map.getLayer("line-layer")) map.removeLayer("line-layer");
    if (map.getSource("line")) map.removeSource("line");
    lineSourceAdded.current = false;
    waypointMarkers.current.forEach((m) => m.remove());
    waypointMarkers.current = [];
    removeVertexLayer(map);
    lastBBox.current = null;
    clearInterpDots();
    linePoints.current = [];
    onClear?.();
  }

  const hint: HintLine = disabled
    ? { note: "View only", hints: [] }
    : mode === "grid"
      ? { hints: [gestureHint("Drag", "Draw the area", 1)] }
      : mode === "pin"
        ? { hints: [gestureHint("Click", "Place the cable", 1)] }
        : linePoints.current.length > MARKER_LIMIT
          ? { hints: [gestureHint("Click", "Add a point", 1)] }
          : { hints: [gestureHint("Click", "Add a point", 1), gestureHint("Drag a point", "Move it", 2)] };

  return (
    <div className={cn("flex min-w-0 flex-col overflow-hidden rounded-lg border border-rule bg-sunken", className)}>
      {keyMissing ? (
        /* No key: the map cannot load, so this panel stands in for it. */
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="flex max-w-sm flex-col items-center gap-2 text-center">
            <MapIcon className="h-5 w-5 text-ink-3" aria-hidden="true" />
            <h4 className="ui-heading">Map key needed</h4>
            <p className="ui-help">
              {keyMissingHelp ?? "Maps use a free Maptiler key. Add yours to show the basemap. The coordinate fields work without it."}
            </p>
            <button
              type="button"
              onClick={() => setKeySettingsOpen(true)}
              className="ui-btn ui-btn-secondary mt-2"
              data-tip="Paste your free Maptiler key so the basemap can load. It is kept on this computer only."
            >
              <KeyRound className="h-4 w-4" aria-hidden="true" />
              Set map key
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Toolbar: basemap and Clear, outside the map so nothing covers it. */}
          <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-rule px-2">
            <div className="ui-segmented" role="group" aria-label="Basemap">
              {(["dark", "terrain", "satellite"] as MapStyle[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setStyle(s)}
                  aria-pressed={style === s}
                  data-tip={STYLE_TIPS[s]}
                  className="ui-segment"
                >
                  {STYLE_LABELS[s]}
                </button>
              ))}
            </div>
            {!disabled && (
              <button type="button" onClick={clearAll} className="ui-btn ui-btn-sm ui-btn-ghost" data-tip="Remove everything drawn on the map: the area, route points or pin. Nothing is saved until you press Save.">
                <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
                Clear
              </button>
            )}
          </div>

          <div className={cn("relative min-h-0 flex-1", !disabled && "[&_canvas]:!cursor-crosshair")}>
            {/* h-full, not `absolute inset-0`: MapLibre's own stylesheet gives
                this element `.maplibregl-map { position: relative }`, which
                loads after Tailwind and wins, so an absolutely positioned
                container collapses to 0 px and the map never shows. */}
            <div ref={containerRef} className="h-full w-full" />
            {loadProblem && (
              <div className="absolute inset-0 z-10 flex items-center justify-center bg-sunken/95 p-6">
                <div className="flex max-w-sm flex-col items-center gap-2 text-center" role="alert">
                  <TriangleAlert className="h-5 w-5 text-caution" aria-hidden="true" />
                  <p className="ui-help">{loadProblem}</p>
                  <button
                    type="button"
                    onClick={() => setKeySettingsOpen(true)}
                    className="ui-btn ui-btn-secondary mt-1"
                    data-tip="Check or replace the Maptiler key the basemap loads with"
                  >
                    <KeyRound className="h-4 w-4" aria-hidden="true" />
                    Change map key
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Readout strip: the coordinates under the pointer, or a hint. */}
          <div className="flex h-8 shrink-0 items-center gap-4 border-t border-rule px-3 text-label" aria-live="off">
            {mouseCoords ? (
              <span className="ui-num flex min-w-0 items-center gap-4 whitespace-nowrap" data-tip="The latitude and longitude under the pointer">
                <span><span className="font-sans text-ink-3">Latitude </span><span className="text-ink">{mouseCoords.lat.toFixed(4)}°</span></span>
                <span><span className="font-sans text-ink-3">Longitude </span><span className="text-ink">{mouseCoords.lng.toFixed(4)}°</span></span>
              </span>
            ) : (
              <GestureHints note={hint.note} hints={hint.hints} />
            )}
          </div>
        </>
      )}

      <MapKeySettings open={keySettingsOpen} onClose={() => setKeySettingsOpen(false)} />
    </div>
  );
});

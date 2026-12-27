// The tools that draw a region on a map: a line traced around it, or a polygon put corner by corner. Terra Draw does the
// drawing, and is loaded when a tool is first used.
import type { Map as MapLibreMap } from "maplibre-gl";
import type { TerraDraw } from "terra-draw";
import { isInside, type Ring } from "./region.js";
import type { Tone } from "./tone.js";

export type DrawTool = "freehand" | "polygon";
export const DRAW_TOOLS: readonly DrawTool[] = ["freehand", "polygon"];

const COLOR = "#7846be";

/** The layers of the drawing start with this. The first is empty, and the marks go under it. */
const PREFIX = "queria-draw";

/** Keeps the drawing over the marks, which are added again when their rows change. */
const keepOnTop = (map: MapLibreMap): void => {
  map.addLayer({ id: PREFIX, type: "background", layout: { visibility: "none" } });
  map.on("styledata", () => {
    const order = map.getLayersOrder();
    const own = order.filter((id) => id.startsWith(PREFIX));
    if (order.slice(-own.length).every((id) => id.startsWith(PREFIX))) return;
    own.forEach((id) => map.moveLayer(id));
  });
};

/** Whether a place of a map belongs to the drawing, by map */
const claims = new WeakMap<MapLibreMap, (at?: { lng: number; lat: number }) => boolean>();

/** The layer the marks deck.gl draws go under, on a map with drawing tools */
export const drawnOver = (map: MapLibreMap): string | undefined => (claims.has(map) ? PREFIX : undefined);

const TEXT = {
  ja: { move: "地図を動かす", freehand: "なぞって囲む", polygon: "角を押して囲む", clear: "囲みを消す", freehandHint: "集計する範囲を、押したままなぞってください", polygonHint: "角を順に押し、最初の角を押すと閉じます" },
  en: { move: "Move the map", freehand: "Trace a region", polygon: "Draw a polygon", clear: "Clear the region", freehandHint: "Press and trace around the region", polygonHint: "Click the corners, then the first one to close" },
} as const;

const ICONS = {
  move: '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
  freehand: '<path d="M7 18c-4-2-5-8-1-11s8 0 11-1 5 5 2 8-3 1-5 3-4 3-7 1z" stroke-dasharray="3 2.5"/>',
  polygon: '<path d="M5 8l8-4 7 7-4 9-10-2z"/><circle cx="5" cy="8" r="1.8"/><circle cx="13" cy="4" r="1.8"/><circle cx="20" cy="11" r="1.8"/><circle cx="16" cy="20" r="1.8"/><circle cx="6" cy="18" r="1.8"/>',
  clear: '<path d="M6 6l12 12M18 6L6 18"/>',
} as const;

/** Whether a tool is drawing, or, with a place, whether a click there edits the region: the marks under it are left alone */
export const isDrawingAt = (map: MapLibreMap, at?: { lng: number; lat: number }): boolean => claims.get(map)?.(at) ?? false;

const loadDraw = async (map: MapLibreMap): Promise<TerraDraw> => {
  const [{ TerraDraw: Draw, TerraDrawFreehandMode, TerraDrawPolygonMode, TerraDrawSelectMode }, { TerraDrawMapLibreGLAdapter }] = await Promise.all([
    import("terra-draw"),
    import("terra-draw-maplibre-gl-adapter"),
  ]);
  const styles = { fillColor: COLOR, fillOpacity: 0.12, outlineColor: COLOR, outlineWidth: 2 } as const;
  return new Draw({
    adapter: new TerraDrawMapLibreGLAdapter({ map, prefixId: PREFIX }),
    modes: [
      new TerraDrawFreehandMode({ styles, drawInteraction: "click-drag", minDistance: 8 }),
      new TerraDrawPolygonMode({ styles, pointerDistance: 16 }),
      new TerraDrawSelectMode({
        styles: { selectedPolygonColor: COLOR, selectedPolygonFillOpacity: 0.12, selectedPolygonOutlineColor: COLOR, selectedPolygonOutlineWidth: 2, selectionPointColor: "#ffffff", selectionPointOutlineColor: COLOR, selectionPointOutlineWidth: 2, midPointColor: COLOR },
        flags: {
          freehand: { feature: { draggable: true } },
          polygon: { feature: { draggable: true, coordinates: { draggable: true, midpoints: true, deletable: true } } },
        },
        keyEvents: { deselect: "Escape", delete: null, rotate: null, scale: null },
      }),
    ],
  });
};

export type DrawRegionOptions = {
  tools?: readonly DrawTool[];
  tone: Tone;
  locale?: string;
  /** Called with the ring drawn or edited, or null once it is cleared */
  onRegion: (ring: Ring | null) => void;
  /** Called when the drawing tools cannot be loaded */
  onError: (error: unknown) => void;
};

/** Puts the tools on the map. A map holds one region: drawing another replaces it. */
export const drawRegion = (element: HTMLElement, map: MapLibreMap, { tools = DRAW_TOOLS, tone, locale, onRegion, onError }: DrawRegionOptions): { clear: () => void } => {
  keepOnTop(map);
  const text = TEXT[locale?.startsWith("ja") ? "ja" : "en"];
  const colors = tone === "dark" ? "background:#171717;color:#e5e5e5" : "background:#fff;color:#18181b";
  const bar = Object.assign(document.createElement("div"), { className: "queria-map-draw" });
  bar.setAttribute("role", "toolbar");
  bar.style.cssText = `position:absolute;top:8px;right:8px;z-index:2;display:flex;flex-direction:column;border-radius:6px;overflow:hidden;box-shadow:0 1px 4px rgb(0 0 0/.3);${colors}`;
  const hint = Object.assign(document.createElement("div"), { className: "queria-map-draw-hint" });
  hint.setAttribute("role", "status");
  hint.style.cssText = `position:absolute;bottom:36px;left:50%;transform:translateX(-50%);z-index:2;display:none;max-width:calc(100% - 32px);box-sizing:border-box;padding:4px 10px;border-radius:6px;font:12px/1.5 sans-serif;pointer-events:none;box-shadow:0 1px 4px rgb(0 0 0/.3);${colors}`;

  let tool: DrawTool | null = null;
  let ring: Ring | null = null;
  let loading: Promise<TerraDraw> | undefined;
  claims.set(map, (at) => tool !== null || (at !== undefined && ring !== null && isInside(ring, at.lng, at.lat)));

  const button = (name: keyof typeof ICONS, onClick: () => void): HTMLButtonElement => {
    const b = Object.assign(document.createElement("button"), { type: "button", title: text[name], onclick: onClick });
    b.setAttribute("aria-label", text[name]);
    b.style.cssText = "all:unset;box-sizing:border-box;width:36px;height:36px;display:grid;place-items:center;cursor:pointer";
    b.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
    return b;
  };
  const show = (): void => {
    buttons.forEach(([name, b]) => {
      const on = name === (tool ?? "move");
      b.setAttribute("aria-pressed", String(on));
      b.style.background = on ? COLOR : "";
      b.style.color = on ? "#fff" : "";
    });
    clearButton.style.display = ring ? "grid" : "none";
    hint.style.display = tool ? "" : "none";
    hint.textContent = tool ? text[`${tool}Hint`] : "";
  };
  const start = async (): Promise<TerraDraw> => {
    const draw = await loadDraw(map);
    draw.start();
    draw.on("finish", (id) => {
      const feature = draw.getSnapshotFeature(id);
      if (feature?.geometry.type !== "Polygon") return;
      ring = feature.geometry.coordinates[0] as [number, number][];
      onRegion(ring);
      show();
      // Once Terra Draw is done with the event. The click that closed the polygon must not reach the marks under it either.
      if (tool)
        setTimeout(() => {
          const others = draw.getSnapshot().flatMap((f) => (f.id !== undefined && f.id !== id && f.geometry.type === "Polygon" ? [f.id] : []));
          draw.removeFeatures(others);
          pick(null, id);
        });
    });
    return draw;
  };
  const loaded = (): Promise<TerraDraw> => (loading ??= start());
  /** Null moves the map, and the region can be edited: `selected` shows its corners. */
  const pick = (next: DrawTool | null, selected?: string | number): void => {
    tool = next;
    // One finger draws, also where one finger scrolls the page.
    if (gestures) map.cooperativeGestures[next ? "disable" : "enable"]();
    show();
    if (!next && !loading) return;
    void loaded()
      .then((draw) => {
        draw.setMode(tool ?? "select");
        if (!tool && selected !== undefined) draw.selectFeature(selected);
      })
      .catch((error: unknown) => {
        loading = undefined;
        tool = null;
        show();
        onError(error);
      });
  };
  const clear = (): void => {
    ring = null;
    show();
    void loading?.then((draw) => draw.clear());
  };
  const gestures = map.cooperativeGestures?.isEnabled() ?? false;
  const buttons = [["move", button("move", () => pick(null))] as const, ...tools.map((t) => [t, button(t, () => pick(t))] as const)];
  const clearButton = button("clear", () => {
    clear();
    onRegion(null);
  });
  bar.append(...buttons.map(([, b]) => b), clearButton);
  element.append(bar, hint);
  show();
  return { clear };
};

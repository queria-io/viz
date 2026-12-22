// The tooltip of a map: one for all its layers, in the look shared with charts. It follows the pointer.
// A finger does not hover: a tap shows it at that place, until a second tap there, one beside the layers, or Escape.
import type { LngLat, Map as MaplibreMap, MapMouseEvent, Point, Popup } from "maplibre-gl";
import { type Tone } from "./tone.js";
import { tooltipBody, tooltipCss, tooltipLines, watchTouch } from "../render/tooltip.js";

type TextAt = (point: Point) => string[];
type MapTooltip = { add: (textAt: TextAt) => () => void };

const tooltips = new WeakMap<MaplibreMap, MapTooltip>();

/** The map's tooltip, made on the first call. `add` shows the text of a layer in it, and returns what takes it out. */
export const mapTooltip = (map: MaplibreMap, MapPopup: typeof Popup, tone: Tone = "light"): MapTooltip => {
  const known = tooltips.get(map);
  if (known) return known;
  const layers = new Set<TextAt>();
  const popup = new MapPopup({ closeButton: false, closeOnClick: false, offset: 10, maxWidth: "none" });
  let at: LngLat | null = null;
  let tapped: string | null = null;
  // Layers added later are drawn over the earlier ones.
  const textAt = (point: Point): string | undefined => [...layers].reverse().flatMap((f) => f(point))[0];
  const hide = (): void => {
    at = tapped = null;
    popup.remove();
  };
  const draw = (place: LngLat, text: string | undefined): void => {
    if (!text) {
      hide();
      return;
    }
    at = place;
    popup.setLngLat(place).setDOMContent(tooltipBody(tooltipLines(text), tone)).addTo(map);
    const el = popup.getElement();
    el.style.pointerEvents = "none";
    el.setAttribute("role", "tooltip");
    const content = el.querySelector<HTMLElement>(".maplibregl-popup-content");
    const arrow = el.querySelector<HTMLElement>(".maplibregl-popup-tip");
    if (content) content.style.cssText = tooltipCss(tone);
    if (arrow) arrow.style.display = "none";
  };
  const touched = watchTouch(map.getContainer());
  // A tap also sends a mousemove, just before its click.
  map.on("mousemove", (e: MapMouseEvent) => {
    if (tapped === null) draw(e.lngLat, textAt(e.point));
  });
  map.on("mouseout", () => {
    if (tapped === null) hide();
  });
  map.on("click", (e: MapMouseEvent) => {
    if (!touched()) return;
    const text = textAt(e.point);
    if (text === undefined || text === tapped) {
      hide();
      return;
    }
    draw(e.lngLat, text);
    tapped = text;
  });
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") hide();
  };
  const onPress = (e: Event): void => {
    if (at && !(e.target instanceof Node && map.getContainer().contains(e.target))) hide();
  };
  document.addEventListener("keydown", onKey);
  document.addEventListener("pointerdown", onPress);
  map.on("remove", () => {
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("pointerdown", onPress);
  });
  // A layer drawn again, for example after a filter, may have another value at the same place, or none.
  const refresh = (): void => {
    if (!at) return;
    const text = textAt(map.project(at));
    draw(at, text);
    if (tapped !== null) tapped = text ?? null;
  };
  const changed = (): void => {
    if (at) void map.once("idle", refresh);
  };
  const tooltip: MapTooltip = {
    add: (f) => {
      layers.add(f);
      changed();
      return () => {
        layers.delete(f);
        changed();
      };
    },
  };
  tooltips.set(map, tooltip);
  return tooltip;
};

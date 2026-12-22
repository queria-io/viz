// Shows what Plot's tips say in the tooltip shared with maps. Plot finds the row under the pointer and formats its
// values. This draws them. It only shows values: what a click selects is shown by the marks themselves. A finger does not
// hover, so after a tap the tooltip stays until the selection is let go.
import type { Tone } from "../render/look.js";
import { placeTooltip, tooltipBody, tooltipCss, tooltipLines, type TooltipLine } from "../render/tooltip.js";

type Tip = { lines: TooltipLine[]; x: number; y: number; tone: Tone };
type Tooltip = {
  /** What the tip `key` points at now, or null. A plot with several tips calls this for each. */
  show: (key: string, tip: Tip | null) => void;
  /** Hide it until the pointer comes back */
  hide: () => void;
  /** Forget the rows of an earlier drawing */
  clear: () => void;
};

/** What a tooltip should leave to read: the numbers, the names and the legend of the figure, and the lines above it */
const WRITTEN = "svg text, [class*='-swatches'], .queria-block-title, .queria-block-description";

const tooltips = new WeakMap<Element, Tooltip>();

/** The tooltip of the plot that draws in `svg` */
export const tooltipOf = (svg: Element | null | undefined): Tooltip | undefined => {
  const plot = svg?.closest("div.plot");
  return plot ? tooltips.get(plot) : undefined;
};

/** The lines of a tip drawn by Plot: one tspan a line, with the name in bold and the full text of a cut line as its title */
export const linesOf = (tip: Element): TooltipLine[] =>
  [...tip.querySelectorAll(":scope > g > text > tspan")].flatMap((line) => {
    const name = line.querySelector('tspan[font-weight="bold"]')?.textContent ?? "";
    const text = [...line.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? "").join("");
    const value = (line.querySelector("title")?.textContent ?? text).replaceAll("\u200b", "").trim();
    if (name) return [[name, value] as const];
    return value ? tooltipLines(value) : [];
  });

/** Give the plot its tooltip, once. */
export const addTooltip = (element: HTMLElement): Tooltip => {
  const tips = new Map<string, Tip>();
  let away = false;
  let box: HTMLElement | null = null;
  // Where the pointer is, in the page: the tooltip stays next to it, as it moves within a mark too. Plot's point of
  // the row (the end of a bar, the middle of a band) can be far from it.
  let pointer: { x: number; y: number } | null = null;
  let at: { x: number; y: number } | null = null;
  const place = (): void => {
    if (!box || !at) return;
    const frame = element.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    const written = [...(element.closest(".queria-block") ?? element).querySelectorAll(WRITTEN)].filter((el) => !box?.contains(el)).map((el) => el.getBoundingClientRect());
    const room = { left: 8, top: 8, width: clientWidth - 16, height: clientHeight - 16 };
    const { left, top } = placeTooltip(pointer ?? { x: frame.left + at.x, y: frame.top + at.y }, box.getBoundingClientRect(), room, written);
    box.style.left = `${left - frame.left}px`;
    box.style.top = `${top - frame.top}px`;
  };
  const draw = (): void => {
    const tip = away ? undefined : [...tips.values()].at(-1);
    box?.remove();
    box = null;
    if (!tip) return;
    box = document.createElement("div");
    box.setAttribute("role", "tooltip");
    box.style.cssText = `${tooltipCss(tip.tone)};position:absolute;z-index:10;left:0;top:0`;
    box.append(tooltipBody(tip.lines, tip.tone));
    element.append(box);
    at = { x: tip.x, y: tip.y };
    place();
  };
  const tooltip: Tooltip = {
    show: (key, tip) => {
      tips.delete(key);
      if (tip) tips.set(key, tip);
      draw();
    },
    hide: () => {
      away = true;
      draw();
    },
    clear: () => {
      tips.clear();
      draw();
    },
  };
  element.style.position ||= "relative";
  // Plot keeps its own tip after a press with a mouse, and then follows the pointer no more. A click selects
  // here, so Plot is told of every press as one by a finger, which it leaves alone.
  element.addEventListener("pointerdown", (e) => Object.defineProperty(e, "pointerType", { configurable: true, value: "touch" }), true);
  element.addEventListener("pointerdown", (e) => Reflect.deleteProperty(e, "pointerType"));
  const back = (): void => {
    if (!away) return;
    away = false;
    draw();
  };
  const follow = (e: PointerEvent): void => {
    pointer = { x: e.clientX, y: e.clientY };
    place();
  };
  // Before Plot's own listeners, so that the tooltip it asks for is placed where this pointer is.
  element.addEventListener("pointermove", follow, true);
  element.addEventListener("pointerdown", follow, true);
  element.addEventListener("pointerleave", () => (pointer = null));
  element.addEventListener("pointermove", back);
  element.addEventListener("pointerdown", back);
  // The page scrolls under a finger: what it passed over was not asked for.
  element.addEventListener("pointercancel", tooltip.hide);
  const release = (e: Event): void => {
    if (!element.isConnected) {
      document.removeEventListener("pointerdown", release);
      document.removeEventListener("keydown", release);
    } else if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target instanceof Node && element.contains(e.target))) {
      tooltip.hide();
    }
  };
  document.addEventListener("pointerdown", release);
  document.addEventListener("keydown", release);
  tooltips.set(element, tooltip);
  return tooltip;
};

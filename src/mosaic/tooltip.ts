// Shows what Plot's tips say in the tooltip shared with maps. Plot finds the row under the pointer and formats its
// values. This draws them. It only shows values: what a click selects is shown by the marks themselves. A finger does not
// hover, so after a tap the tooltip stays until the selection is let go. With a mouse it stays beside the pointer. A finger
// would cover it there, so after a tap it stands at the row.
import { TONES, type Tone } from "../render/look.js";
import { placeTooltip, type Side, tooltipBody, tooltipCss, tooltipLines, type TooltipLine } from "../render/tooltip.js";

type Tip = {
  lines: TooltipLine[];
  /** The row in the plot */
  x: number;
  y: number;
  tone: Tone;
  /** Whether the row is a point, which a ring shows as the tooltip may stand away from it */
  dot?: boolean;
};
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
export const addTooltip = (element: HTMLElement, signal?: AbortSignal): Tooltip => {
  const tips = new Map<string, Tip>();
  let away = false;
  let box: HTMLElement | null = null;
  let ring: HTMLElement | null = null;
  let mouse: { x: number; y: number } | null = null;
  let side: Side | undefined;
  const shown = (): Tip | undefined => (away ? undefined : [...tips.values()].at(-1));
  /** `moved`: the pointer moved within the row, so what is written around is not looked at again */
  const place = (tip: Tip, moved = false): void => {
    if (!box) return;
    const frame = element.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    const room = { left: 8, top: 8, width: clientWidth - 16, height: clientHeight - 16 };
    const written = moved
      ? []
      : [...(element.closest(".queria-block") ?? element).querySelectorAll(WRITTEN)].filter((el) => !box?.contains(el)).map((el) => el.getBoundingClientRect());
    const placed = placeTooltip(mouse ?? { x: frame.left + tip.x, y: frame.top + tip.y }, box.getBoundingClientRect(), room, written, { last: side });
    side = placed.side;
    box.style.left = `${placed.left - frame.left}px`;
    box.style.top = `${placed.top - frame.top}px`;
  };
  const draw = (): void => {
    const tip = shown();
    box?.remove();
    ring?.remove();
    box = ring = null;
    if (!tip) {
      side = undefined;
      return;
    }
    if (tip.dot) {
      ring = document.createElement("div");
      ring.style.cssText = `position:absolute;z-index:9;left:${tip.x - 7}px;top:${tip.y - 7}px;box-sizing:border-box;width:14px;height:14px;border-radius:50%;border:2px solid ${TONES[tip.tone].fg};pointer-events:none`;
      element.append(ring);
    }
    box = document.createElement("div");
    box.setAttribute("role", "tooltip");
    box.style.cssText = `${tooltipCss(tip.tone)};position:absolute;z-index:10;left:0;top:0`;
    box.append(tooltipBody(tip.lines, tip.tone));
    element.append(box);
    place(tip);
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
  // Before Plot reads the event, so that a new row is drawn where the pointer is now
  const follow = (e: PointerEvent): void => {
    mouse = e.pointerType === "touch" ? null : { x: e.clientX, y: e.clientY };
  };
  element.addEventListener("pointermove", follow, { capture: true, signal });
  element.addEventListener("pointerdown", follow, { capture: true, signal });
  // Plot keeps its own tip after a press with a mouse, and then follows the pointer no more. A click selects
  // here, so Plot is told of every press as one by a finger, which it leaves alone.
  element.addEventListener("pointerdown", (e) => Object.defineProperty(e, "pointerType", { configurable: true, value: "touch" }), { capture: true, signal });
  element.addEventListener("pointerdown", (e) => Reflect.deleteProperty(e, "pointerType"), { signal });
  const back = (): void => {
    if (away) {
      away = false;
      draw();
      return;
    }
    const tip = shown();
    if (tip) place(tip, true);
  };
  element.addEventListener("pointermove", back, { signal });
  element.addEventListener("pointerdown", back, { signal });
  // The page scrolls under a finger: what it passed over was not asked for.
  element.addEventListener("pointercancel", tooltip.hide, { signal });
  const release = (e: Event): void => {
    if (!element.isConnected) {
      document.removeEventListener("pointerdown", release);
      document.removeEventListener("keydown", release);
    } else if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target instanceof Node && element.contains(e.target))) {
      tooltip.hide();
    }
  };
  document.addEventListener("pointerdown", release, { signal });
  document.addEventListener("keydown", release, { signal });
  signal?.addEventListener("abort", () => {
    tooltip.clear();
    tooltips.delete(element);
  }, { once: true });
  tooltips.set(element, tooltip);
  return tooltip;
};

// Mosaic lays a plot and its legends side by side in a row, so a legend takes its width from the figure. Queria draws
// the legends over a corner of the plotting area where no mark is drawn, so the figure keeps its width and height. A
// figure with no empty corner large enough gets its legends above it, at its left edge.

/** A rectangle in the page's pixels */
export type Rect = { left: number; top: number; right: number; bottom: number };
export type Point = { x: number; y: number };

/** Room kept between the legend and the edge of the plotting area */
const INSET = 4;
/** Distance between the points read along a line or an area */
const STEP = 4;

/** The corners a legend can take, in the order they are tried: legends are read from the top. */
export const CORNERS = ["top-right", "top-left", "bottom-right", "bottom-left"] as const;
export type Corner = (typeof CORNERS)[number];

/** The rectangle of a legend of the given size placed in a corner of the area */
export const cornerRect = (area: Rect, size: { width: number; height: number }, corner: Corner): Rect => {
  const left = corner.endsWith("left") ? area.left + INSET : area.right - INSET - size.width;
  const top = corner.startsWith("top") ? area.top + INSET : area.bottom - INSET - size.height;
  return { left, top, right: left + size.width, bottom: top + size.height };
};

const overlaps = (a: Rect, b: Rect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const inside = (r: Rect, p: Point): boolean => p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;

/** Whether a legend of the given size fits in the area with room kept around it */
const fits = (area: Rect, size: { width: number; height: number }): boolean =>
  size.width + INSET * 2 <= area.right - area.left && size.height + INSET * 2 <= area.bottom - area.top;

/**
 * The first corner of the area where a legend of the given size covers no mark, or null when it does not fit in the
 * area or covers marks in every corner.
 */
export const emptyCorner = (area: Rect, size: { width: number; height: number }, boxes: readonly Rect[], points: readonly Point[]): Corner | null => {
  if (!fits(area, size)) return null;
  return CORNERS.find((c) => {
    const r = cornerRect(area, size, c);
    return !boxes.some((b) => overlaps(r, b)) && !points.some((p) => inside(r, p));
  }) ?? null;
};

/** Plot's marks, without the axes, the grid and the frame */
const MARKS = "g[aria-label]:not([aria-label*='axis']):not([aria-label*='grid']):not([aria-label='frame'])";

/** The window of the figure's document, whose classes and styles the figure's elements have */
type View = Window & typeof globalThis;

const rectOf = (r: DOMRect): Rect => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });

/**
 * Where the marks of a figure are drawn near the given rectangles: the boxes of its shapes and areas, and points along
 * its lines. Marks away from all of them are left out, so a line is read point by point only where a legend could go.
 */
const marksOf = (svg: SVGSVGElement, view: View, near: readonly Rect[]): { boxes: Rect[]; points: Point[] } => {
  const boxes: Rect[] = [];
  const points: Point[] = [];
  svg.querySelectorAll<SVGGraphicsElement>(`${MARKS} *`).forEach((el) => {
    if (el instanceof view.SVGGElement) return;
    const box = rectOf(el.getBoundingClientRect());
    if (!near.some((r) => overlaps(r, box))) return;
    // A filled path (an area) covers its box; a line covers the points along it.
    if (el instanceof view.SVGPathElement && view.getComputedStyle(el).fill === "none") {
      const ctm = el.getScreenCTM();
      if (!ctm) return;
      const length = el.getTotalLength();
      for (let at = 0; at <= length; at += STEP) {
        const p = el.getPointAtLength(at).matrixTransform(ctm);
        points.push({ x: p.x, y: p.y });
      }
      return;
    }
    boxes.push(box);
  });
  return { boxes, points };
};

type MosaicPlot = {
  element: HTMLElement;
  render: () => Promise<void>;
  getAttribute: (name: string) => unknown;
  setAttribute?: (name: string, value: unknown) => unknown;
  legends?: readonly { legend: { element: HTMLElement } }[];
};

const OVER = "position:absolute;display:flex;flex-direction:column;gap:2px;pointer-events:none";
const ABOVE = "display:flex;flex-direction:column;gap:2px;order:-1";

/** The observer that places the legends again when the figure changes size, for each plot */
const watching = new WeakMap<MosaicPlot, ResizeObserver>();

/** The height a plot was given, and how often its legends have changed it */
const heights = new WeakMap<MosaicPlot, { given: number; changes: number }>();
/** A figure settles in one or two changes. More would go back and forth between a corner and the room above. */
const MAX_CHANGES = 4;

/** Draw the figure without the height its legends take above it, so that both fit where the figure was. */
const leave = (plot: MosaicPlot, above: number): void => {
  const height = Number(plot.getAttribute("height"));
  const { given, changes } = heights.get(plot) ?? { given: height, changes: 0 };
  const next = given - above;
  if (!plot.setAttribute || !(next >= 120) || Math.abs(next - height) < 2 || changes >= MAX_CHANGES) return;
  heights.set(plot, { given, changes: changes + 1 });
  plot.setAttribute("height", next);
  void plot.render();
};

/** Place the box of legends over an empty corner of the figure's plotting area, or above the figure. */
const layout = (plot: MosaicPlot, svg: SVGSVGElement, view: View, box: HTMLElement): void => {
  // The legends are measured stacked in a box as wide as the plotting area, outside the flow of the figure.
  box.style.cssText = OVER;
  const figure = svg.getBoundingClientRect();
  const scale = Number(svg.getAttribute("width") ?? figure.width) / (figure.width || 1);
  const margin = (name: string, fallback: number): number => Number(plot.getAttribute(name) ?? fallback) / scale;
  const area: Rect = {
    left: figure.left + margin("marginLeft", 40),
    top: figure.top + margin("marginTop", 20),
    right: figure.right - margin("marginRight", 20),
    bottom: figure.bottom - margin("marginBottom", 30),
  };
  box.style.maxWidth = `${Math.max(0, area.right - area.left - INSET * 2)}px`;
  // A legend that cannot wrap (a ramp) runs past the box's max-width: take the width of what is drawn.
  const measured = box.getBoundingClientRect();
  const size = { width: Math.max(measured.width, box.scrollWidth), height: Math.max(measured.height, box.scrollHeight) };
  // Marks are read only when the legends fit at all: a figure with no size (hidden, or a DOM without layout) has none.
  let corner: Corner | null = null;
  if (fits(area, size)) {
    const { boxes, points } = marksOf(svg, view, CORNERS.map((c) => cornerRect(area, size, c)));
    corner = emptyCorner(area, size, boxes, points);
  }
  if (corner === null) {
    box.style.cssText = ABOVE;
    leave(plot, Math.ceil(box.getBoundingClientRect().height));
    return;
  }
  const at = cornerRect(area, size, corner);
  const parent = plot.element.getBoundingClientRect();
  box.style.left = `${at.left - parent.left}px`;
  box.style.top = `${at.top - parent.top}px`;
  leave(plot, 0);
};

/**
 * Plot makes no legend when the figure has no scale for it, such as a column of CSS colors: Mosaic then writes the
 * word "undefined" where the legend goes. Take that element away.
 */
const dropEmptyLegends = (plot: MosaicPlot): void =>
  plot.legends?.forEach(({ legend }) => legend.element.childElementCount === 0 && legend.element.remove());

/** Put the legends of a drawn plot over an empty corner of its plotting area, or above the figure. */
const placeLegends = (plot: MosaicPlot): void => {
  watching.get(plot)?.disconnect();
  watching.delete(plot);
  const svg = plot.element.querySelector<SVGSVGElement>(":scope > svg");
  const view = svg?.ownerDocument.defaultView;
  const legends = (plot.legends ?? []).map(({ legend }) => legend.element).filter((el) => el.parentElement === plot.element);
  if (!svg?.isConnected || !view || legends.length === 0) return;
  const box = document.createElement("div");
  // Plot writes legends at 10px: write them as large as the axes.
  const fontSize = view.getComputedStyle(svg).fontSize;
  legends.forEach((el) => {
    el.style.pointerEvents = "auto";
    el.querySelectorAll<HTMLElement>("[class*='-swatches']").forEach((s) => (s.style.fontSize = fontSize));
  });
  box.append(...legends);
  plot.element.append(box);
  layout(plot, svg, view, box);
  // The figure scales with its container (max-width: 100%) without drawing again, and has no size while it is hidden:
  // place the legends again for its new size.
  if (typeof view.ResizeObserver !== "function") return;
  let last = svg.getBoundingClientRect();
  const observer = new view.ResizeObserver(() => {
    if (!svg.isConnected) {
      observer.disconnect();
      return;
    }
    const now = svg.getBoundingClientRect();
    if (now.width === last.width && now.height === last.height) return;
    last = now;
    layout(plot, svg, view, box);
  });
  observer.observe(svg);
  watching.set(plot, observer);
};

/**
 * Take away the ⚠️ Plot draws at the top right of a figure that logged warnings (such as dates on the band axis of
 * bars). Readers cannot act on it; the warnings stay in the console for whoever writes the spec.
 */
const dropWarningMark = (plot: MosaicPlot): void =>
  plot.element.querySelectorAll(":scope > svg > text").forEach((el) => el.textContent?.startsWith("\u26a0") && el.remove());

/**
 * Draw the legends of each plot under the element over an empty corner of the figure whenever it draws, without the
 * mark of Plot's warnings.
 */
export const placePlotLegends = (root: Element) => {
  const restore: (() => void)[] = [];
  const plots = root.matches("div.plot") ? [root] : root.querySelectorAll("div.plot");
  plots.forEach((node) => {
    const el = node as HTMLElement & { value?: MosaicPlot };
    const plot = el.value;
    if (!plot || typeof plot.render !== "function") return;
    Object.assign(el.style, { position: "relative", flexDirection: "column", alignItems: "flex-start" });
    const original = plot.render;
    let active = true;
    const render = async () => {
      await original.call(plot);
      if (!active) return;
      dropWarningMark(plot);
      dropEmptyLegends(plot);
      placeLegends(plot);
    };
    plot.render = render;
    restore.push(() => {
      active = false;
      watching.get(plot)?.disconnect();
      watching.delete(plot);
      if (plot.render === render) plot.render = original;
    });
  });
  return () => restore.forEach((undo) => undo());
};

import { Highlight } from "@uwdata/mosaic-plot";
import { ROLES, type Tone } from "../render/look.js";
import type { FocusPlot } from "./focus.js";

export const FADED = "0.35";
export const barsOf = (root: Element): SVGElement[] => [...root.querySelectorAll<SVGElement>(["bar", "rect", "cell"].map((k) => `g[aria-label="${k}"] rect`).join())].filter((b) => !b.closest("[data-whole]"));

/** The bars a `highlight` of the spec has grayed, which it does by their attributes */
const grayedOf = (plot: FocusPlot): Element[] =>
  (plot.interactors ?? []).flatMap((i) => {
    if (!(i instanceof Highlight)) return [];
    const { nodes = [], values = [], channels } = i as unknown as Grayed;
    return [...nodes].filter((n, k) => channels.some(([attr, v], c) => n.getAttribute(attr) === String(v) && values[k]?.[c] !== String(v)));
  });
type Grayed = { nodes?: ArrayLike<Element> & Iterable<Element>; values?: (string | null)[][]; channels: [string, unknown][]; update: () => Promise<void> };

const tones = new WeakMap<HTMLElement, Tone>();

/** A number written on a bar has the color that reads on that bar. On a faded one it takes the color that reads on gray. */
export const inkLabels = (plot: FocusPlot): void => {
  const labels = [...plot.element.querySelectorAll<SVGElement>('g[aria-label="text"] text, g[aria-label="value label"] text')];
  const dim = [...barsOf(plot.element).filter((b) => b.style.opacity === FADED), ...grayedOf(plot)].map((b) => b.getBoundingClientRect());
  const on = labels.map((t) => {
    const { left, right, top, bottom } = t.getBoundingClientRect();
    const [x, y] = [(left + right) / 2, (top + bottom) / 2];
    return dim.some((b) => b.left <= x && x <= b.right && b.top <= y && y <= b.bottom);
  });
  labels.forEach((t, i) => (t.style.fill = on[i] ? ROLES[tones.get(plot.element) ?? "light"]["on-quiet"] : ""));
};

export function followHighlights(plot: FocusPlot, tone: Tone) {
  const { element } = plot;
  const restore: (() => void)[] = [];
  tones.set(element, tone);
  // A highlight grays its bars some time after the click, once it knows which rows are selected.
  (plot.interactors ?? []).forEach((i) => {
    if (!(i instanceof Highlight)) return;
    const highlight = i as unknown as Grayed;
    const original = highlight.update;
    const update = async () => {
      await original.call(highlight);
      if (highlight.update === update) inkLabels(plot);
    };
    highlight.update = update;
    restore.push(() => {
      if (highlight.update === update) highlight.update = original;
    });
  });
  return () => restore.forEach((undo) => undo());
}

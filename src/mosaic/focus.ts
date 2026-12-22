// A click on a bar keeps it as it is and fades the others, and a second click, or one beside the bars, brings them back.
// Where other views read the same data, the click filters them too, and what it selected stays faded as they change. A
// spec that writes its own interactor keeps it.
import { clausePoints, type Selection } from "@uwdata/mosaic-core";
import { Highlight, Toggle } from "@uwdata/mosaic-plot";
import { ROLES, type Tone } from "../render/look.js";
import { watchTouch } from "../render/tooltip.js";
import { addTooltip, tooltipOf } from "./tooltip.js";
import { wholeState } from "./whole.js";

type Mark = { channelField(channel: string, options?: { exact?: boolean }): { as?: string } | null | undefined; data?: unknown };
export type FocusPlot = { element: HTMLElement; interactors?: readonly unknown[]; marks?: readonly unknown[]; markSet?: ReadonlySet<unknown> };

/** The Selection the clicks on a plot set, and the column of the axis its bars stand on */
type Link = { selection: Selection; column: string; source: { reset: () => void }; value: unknown };

const FADED = "0.35";
const links = new WeakMap<HTMLElement, Link>();

const barsOf = (root: Element): SVGElement[] => [...root.querySelectorAll<SVGElement>(["bar", "rect", "cell"].map((k) => `g[aria-label="${k}"] rect`).join())].filter((b) => !b.closest("[data-whole]"));

/** The marks a click selects in the spec's own interactors */
const toggledOf = (plot: FocusPlot): SVGElement[] =>
  (plot.interactors ?? []).flatMap((i) => (i instanceof Toggle ? [...plot.element.querySelectorAll<SVGElement>(`[data-index="${i.mark.index}"]`)] : []));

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
const inkLabels = (plot: FocusPlot): void => {
  const labels = [...plot.element.querySelectorAll<SVGElement>('g[aria-label="text"] text, g[aria-label="value label"] text')];
  const dim = [...barsOf(plot.element).filter((b) => b.style.opacity === FADED), ...grayedOf(plot)].map((b) => b.getBoundingClientRect());
  const on = labels.map((t) => {
    const { left, right, top, bottom } = t.getBoundingClientRect();
    const [x, y] = [(left + right) / 2, (top + bottom) / 2];
    return dim.some((b) => b.left <= x && x <= b.right && b.top <= y && y <= b.bottom);
  });
  labels.forEach((t, i) => (t.style.fill = on[i] ? ROLES[tones.get(plot.element) ?? "light"]["on-quiet"] : ""));
};

const fade = (bars: readonly SVGElement[], kept: (bar: SVGElement) => boolean): void => bars.forEach((b) => (b.style.opacity = kept(b) ? "" : FADED));

/** What a bar is of: the value of its row on the axis it stands on */
const valueOf = (plot: FocusPlot, bar: Element): unknown => {
  const at = Number(bar.closest("[data-index]")?.getAttribute("data-index"));
  const mark = plot.marks?.[at] as Mark | undefined;
  const columns = (mark?.data as { columns?: Record<string, ArrayLike<unknown>> } | undefined)?.columns;
  const row = (bar as Element & { __data__?: number }).__data__;
  const axis = bar.closest("[data-link-axis]")?.getAttribute("data-link-axis") ?? "";
  const name = mark?.channelField(axis, { exact: true })?.as;
  return name === undefined || row === undefined ? undefined : columns?.[name]?.[row];
};

const same = (a: unknown, b: unknown): boolean => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);

const drawFocus = (plot: FocusPlot): void => {
  const link = links.get(plot.element);
  if (link) fade(barsOf(plot.element), (b) => link.value === undefined || same(valueOf(plot, b), link.value));
  inkLabels(plot);
};

/** Make the clicks on the plot's bars select by the value of their axis, in a Selection the other views read. */
export const linkPlot = (plot: FocusPlot, { selection, column, axis }: { selection: Selection; column: string; axis: "x" | "y" }): void => {
  plot.element.dataset.linkAxis = axis;
  const link: Link = { selection, column, value: undefined, source: { reset: () => ((link.value = undefined), drawFocus(plot)) } };
  links.set(plot.element, link);
};

/** Make the plot answer clicks, once. */
export const focusOnClick = (plot: FocusPlot, tone: Tone = "light"): void => {
  const { element } = plot;
  tones.set(element, tone);
  // A highlight grays its bars some time after the click, once it knows which rows are selected.
  (plot.interactors ?? []).forEach((i) => {
    if (!(i instanceof Highlight)) return;
    const highlight = i as unknown as Grayed;
    const update = highlight.update.bind(i);
    highlight.update = async () => {
      await update();
      inkLabels(plot);
    };
  });
  // The figure's numbers are part of the drawing: a click or a drag does not select them, and the pointer stays an arrow.
  element.style.userSelect = "none";
  element.style.setProperty("-webkit-user-select", "none");
  element.style.cursor = "default";
  // Before the tooltip, which changes what a press says of itself
  const touched = watchTouch(element);
  const tooltip = addTooltip(element);
  element.addEventListener("click", (e) => {
    if (plot.interactors?.length) return;
    const bars = barsOf(element);
    const hit = bars.find((b) => b === e.target);
    const link = links.get(element);
    if (link) {
      const value = hit && valueOf(plot, hit);
      const next = same(value, link.value) ? undefined : value;
      if (touched() && next === undefined) tooltip.hide();
      if (next === undefined && link.value === undefined) return;
      link.value = next;
      drawFocus(plot);
      link.selection.update(clausePoints([link.column], next === undefined ? null : [[next]], { source: link.source, clients: plot.markSet as never }));
      return;
    }
    const focused = hit !== undefined && hit.style.opacity !== FADED && bars.some((b) => b.style.opacity === FADED);
    if (touched() && bars.length > 0 && (hit === undefined || focused)) tooltip.hide();
    fade(bars, (b) => hit === undefined || focused || b === hit);
    inkLabels(plot);
  });
};

/** The whole behind a part shows only while a click filters the part. */
export const showWholes = (plot: FocusPlot): void => {
  const marks = (plot.marks ?? []) as Parameters<typeof wholeState>[1];
  marks.forEach((mark, i) => {
    const state = wholeState(mark, marks);
    if (!state) return;
    plot.element.querySelectorAll<SVGElement>(`[data-index="${i}"]`).forEach((g) => {
      g.dataset.whole = "";
      g.style.pointerEvents = "none";
      g.style.display = state.filtered ? "" : "none";
    });
  });
};

/** After each draw: what a click acts on shows the hand, and the numbers written over the bars let the click through. */
export const markClickable = (plot: FocusPlot): void => {
  tooltipOf(plot.element)?.clear();
  drawFocus(plot);
  const toggled = toggledOf(plot);
  const clickable = plot.interactors?.length ? toggled : barsOf(plot.element);
  clickable.forEach((el) => (el.style.cursor = "pointer"));
  plot.element.querySelectorAll<SVGElement>('g[aria-label="text"]').forEach((g) => {
    if (!toggled.includes(g) && !g.querySelector("a")) g.style.pointerEvents = "none";
  });
  // With a finger, dragging over a figure scrolls the page: a range is picked with a mouse or a pen.
  if (globalThis.matchMedia?.("(pointer: coarse)").matches)
    plot.element.querySelectorAll<SVGElement>('g[class^="interval-"] *').forEach((g) => (g.style.pointerEvents = "none"));
};

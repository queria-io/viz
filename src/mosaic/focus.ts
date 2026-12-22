// A click on a bar keeps it as it is and fades the others, and a second click, or one beside the bars, brings them back.
// It only changes how the figure looks: a spec that filters by a click writes its own interactor, and keeps it.
import { Toggle } from "@uwdata/mosaic-plot";

export type FocusPlot = { element: HTMLElement; interactors?: readonly unknown[] };

const FADED = "0.35";

const barsOf = (root: Element): SVGElement[] => [...root.querySelectorAll<SVGElement>(["bar", "rect", "cell"].map((k) => `g[aria-label="${k}"] rect`).join())];

/** The marks a click selects in the spec's own interactors */
const toggledOf = (plot: FocusPlot): SVGElement[] =>
  (plot.interactors ?? []).flatMap((i) => (i instanceof Toggle ? [...plot.element.querySelectorAll<SVGElement>(`[data-index="${i.mark.index}"]`)] : []));

/** Make the plot answer clicks, once. */
export const focusOnClick = (plot: FocusPlot): void => {
  const { element } = plot;
  // The figure's numbers are part of the drawing: a click or a drag does not select them, and the pointer stays an arrow.
  element.style.userSelect = "none";
  element.style.setProperty("-webkit-user-select", "none");
  element.style.cursor = "default";
  element.addEventListener("click", (e) => {
    if (plot.interactors?.length) return;
    const bars = barsOf(element);
    const hit = bars.find((b) => b === e.target);
    const focused = hit !== undefined && hit.style.opacity !== FADED && bars.some((b) => b.style.opacity === FADED);
    bars.forEach((b) => (b.style.opacity = hit === undefined || focused || b === hit ? "" : FADED));
  });
};

/** After each draw: what a click acts on shows the hand, and the numbers written over the bars let the click through. */
export const markClickable = (plot: FocusPlot): void => {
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

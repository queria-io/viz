// Plot's margins are fixed numbers, so long tick labels (large numbers, names on a band axis) are cut at the edge of
// the figure, and so are the texts of marks at the end of the scale (the number past the longest bar) and names turned
// under the x axis. After a plot draws, widen the margin on the side its labels spill over and draw it once more.

import type { Tone } from "../render/look.js";
import { focusOnClick, markClickable, showWholes } from "./focus.js";
import { widthOf } from "./labels.js";
import { thinLabels } from "./thin.js";

type Box = { left: number; right: number; top?: number; bottom?: number };
type Margins = { left: number; right: number };
type Spill = Margins & { bottom: number };

/** Tick labels of the y axes (and of a band of rows), whose width the margins have to hold */
const LABELS = '[aria-label="y-axis tick label"] text, [aria-label="fy-axis tick label"] text';

/**
 * Names of the y axes, which Plot writes turned on its side at the edge of the figure for a band of names (and of rows):
 * the tick labels have to start past them
 */
const NAMES = '[aria-label="y-axis label"] text, [aria-label="fy-axis label"] text';

/** Tick labels of the x axis, which reach below the figure when they are turned */
const X_LABELS = '[aria-label="x-axis tick label"] text';

/** Texts written by marks, such as the value past the end of a bar */
const TEXTS = '[aria-label="text"] text';

/** The part of the figure's width or height that a margin can take for the texts of marks and turned names, however often it draws */
const SPILL_SHARE = 1 / 3;

/** Room kept between a label and the edge of the figure */
const PAD = 4;

/**
 * The room at the left and right edges that the names of the axes turned on their side take: the boxes taller than
 * they are wide, on that half of the figure
 */
export const takenEdges = (figure: Box, names: readonly Box[]): Margins => {
  const upright = names.filter((n) => n.top !== undefined && n.bottom !== undefined && n.bottom - n.top > n.right - n.left);
  const middle = (figure.left + figure.right) / 2;
  return {
    left: Math.max(0, ...upright.filter((n) => n.right <= middle).map((n) => n.right - figure.left + PAD)),
    right: Math.max(0, ...upright.filter((n) => n.left >= middle).map((n) => figure.right - n.left + PAD)),
  };
};

/** The margins that hold the labels, past the room the names of the axes take, or null when the current ones do */
export const fittedMargins = (figure: Box, labels: readonly Box[], margins: Margins, taken: Margins = { left: 0, right: 0 }): Margins | null => {
  const left = Math.max(0, ...labels.map((l) => figure.left + taken.left - l.left));
  const right = Math.max(0, ...labels.map((l) => l.right - (figure.right - taken.right)));
  if (left === 0 && right === 0) return null;
  return {
    left: left > 0 ? Math.ceil(margins.left + left + PAD) : margins.left,
    right: right > 0 ? Math.ceil(margins.right + right + PAD) : margins.right,
  };
};

/** The margins with room for the texts of marks past the sides of the figure, and for the names under the x axis below it */
export const spillMargins = (figure: Required<Box>, texts: readonly Box[], names: readonly Required<Box>[], margins: Spill): Spill => {
  const room = (margin: number, over: readonly number[], size: number): number => {
    const most = Math.max(0, ...over);
    return most > 0 ? Math.max(margin, Math.ceil(Math.min(margin + most + PAD, size * SPILL_SHARE))) : margin;
  };
  const width = figure.right - figure.left;
  return {
    left: room(margins.left, texts.map((t) => figure.left - t.left), width),
    right: room(margins.right, texts.map((t) => t.right - figure.right), width),
    bottom: room(margins.bottom, names.map((n) => n.bottom - figure.bottom), figure.bottom - figure.top),
  };
};

/** The part of the figure's width that the labels of a y axis can take on one line */
const LABEL_SHARE = 1 / 3;

/** A label in two lines, as even as can be: after a space or a punctuation mark, or anywhere when it has neither */
export const inTwoLines = (label: string): readonly [string, string] => {
  const chars = [...label];
  const all = chars.slice(1).map((_, i) => i + 1);
  const marks = all.filter((i) => /[\s・、,/／]/.test(chars[i - 1]));
  const longer = (i: number): number => Math.max(widthOf(chars.slice(0, i).join("")), widthOf(chars.slice(i).join("")));
  const at = (marks.length > 0 ? marks : all).reduce((best, i) => (longer(i) < longer(best) ? i : best));
  return [chars.slice(0, at).join("").trim(), chars.slice(at).join("").trim()];
};

/** Break the labels that would take too much of the figure. Whether any was broken. */
const breakLabels = (labels: readonly Element[], limit: number): boolean => {
  const long = labels.filter((t) => t.childElementCount === 0 && [...(t.textContent ?? "")].length > 1 && t.getBoundingClientRect().width > limit);
  long.forEach((t) => {
    const lines = inTwoLines(t.textContent ?? "").map((line, i) => {
      const span = t.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "tspan");
      span.setAttribute("x", "0");
      span.setAttribute("dy", i === 0 ? "-0.25em" : "1.2em");
      span.textContent = line;
      return span;
    });
    t.replaceChildren(...lines);
  });
  return long.length > 0;
};

type MosaicPlot = {
  element: HTMLElement;
  render: () => Promise<void>;
  getAttribute: (name: string) => unknown;
  setAttribute: (name: string, value: unknown, options?: { silent: boolean }) => boolean;
  interactors?: readonly unknown[];
  /** Resolved when the plot has drawn: Mosaic's queue waits for it before it gives the next client its rows */
  synch?: { resolve: () => void };
};

/** Show the error in the element in place of what it holds */
export const showError = (el: Element, error: unknown): void => {
  const message = document.createElement("p");
  message.className = "queria-error";
  message.style.cssText = "margin:0;white-space:pre-wrap";
  message.textContent = error instanceof Error ? error.message : String(error);
  el.replaceChildren(message);
};

/**
 * Make each plot under the element widen its margins to its labels whenever it draws. A plot that cannot draw its rows
 * (Plot throws on a channel it cannot read) shows the error in its place, instead of an empty figure.
 */
export const fitPlots = (root: Element, { tone = "light", onError }: { tone?: Tone; onError?: (error: unknown) => void } = {}): void => {
  root.querySelectorAll<HTMLElement & { value?: MosaicPlot }>("div.plot").forEach((el) => {
    const plot = el.value;
    if (!plot || typeof plot.render !== "function") return;
    focusOnClick(plot, tone);
    const draw = plot.render.bind(plot);
    const render = async (): Promise<void> => {
      try {
        await draw();
      } catch (error) {
        showError(plot.element, error);
        // Mosaic resolves this only after a draw that succeeds. Left pending, the plots after this one never draw.
        plot.synch?.resolve();
        onError?.(error);
      }
    };
    // Break the labels that are too long, and give the margins that hold the labels when the current ones do not.
    const fit = (): Record<string, number> | null => {
      const svg = plot.element.querySelector("svg");
      if (!svg?.isConnected) return null;
      // The figure can be drawn narrower than its width (max-width: 100%): measure in the figure's own units
      const box = svg.getBoundingClientRect();
      const scale = box.width > 0 ? Number(svg.getAttribute("width") ?? box.width) / box.width : 1;
      const unit = (r: DOMRect): Required<Box> => ({ left: (r.left - box.left) * scale, right: (r.right - box.left) * scale, top: r.top * scale, bottom: r.bottom * scale });
      const texts = [...svg.querySelectorAll(LABELS)];
      const broken = breakLabels(texts, box.width * LABEL_SHARE);
      const labels = texts.map((t) => unit(t.getBoundingClientRect()));
      const margins = { left: Number(plot.getAttribute("marginLeft") ?? 40), right: Number(plot.getAttribute("marginRight") ?? 20) };
      const taken = takenEdges(unit(box), [...svg.querySelectorAll(NAMES)].map((t) => unit(t.getBoundingClientRect())));
      // Broken labels leave the figure the room they no longer take, up to the names of the axes.
      const spare = broken ? Math.floor(Math.min(...labels.map((l) => l.left)) - Math.max(PAD, taken.left)) : 0;
      const fitted = spare > 1 ? { ...margins, left: margins.left - spare } : fittedMargins(unit(box), labels, margins, taken);
      const boxesOf = (selector: string): Required<Box>[] => [...svg.querySelectorAll(selector)].filter((t) => t.textContent).map((t) => unit(t.getBoundingClientRect()));
      const bottom = Number(plot.getAttribute("marginBottom") ?? 30);
      const spill = spillMargins(unit(box), boxesOf(TEXTS), boxesOf(X_LABELS), { ...margins, bottom });
      if (!fitted && spill.left === margins.left && spill.right === margins.right && spill.bottom === bottom) return null;
      return {
        marginLeft: spill.left > margins.left ? Math.max(spill.left, fitted?.left ?? 0) : (fitted?.left ?? margins.left),
        marginRight: Math.max(spill.right, fitted?.right ?? 0),
        ...(spill.bottom > bottom ? { marginBottom: spill.bottom } : {}),
      };
    };
    plot.render = async () => {
      await render();
      const fitted = fit();
      if (fitted) {
        Object.entries(fitted).forEach(([name, value]) => plot.setAttribute(name, value, { silent: true }));
        await render();
        fit();
      }
      const svg = plot.element.querySelector("svg");
      showWholes(plot);
      if (svg?.isConnected) thinLabels(svg);
      markClickable(plot);
    };
  });
};

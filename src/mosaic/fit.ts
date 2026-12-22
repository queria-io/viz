// Plot's margins are fixed numbers, so long tick labels (large numbers, names on a band axis) are cut at the edge of
// the figure. After a plot draws, widen the margin on the side its labels spill over and draw it once more.

import type { Tone } from "../render/look.js";
import { focusOnClick, markClickable, showWholes } from "./focus.js";
import { widthOf } from "./labels.js";
import { thinLabels } from "./thin.js";

type Box = { left: number; right: number };
type Margins = { left: number; right: number };

/** Tick labels of the y axes (and of a band of rows), whose width the margins have to hold */
const LABELS = '[aria-label="y-axis tick label"] text, [aria-label="fy-axis tick label"] text';

/** Room kept between a label and the edge of the figure */
const PAD = 4;

/** The margins that hold the labels, or null when the current ones do */
export const fittedMargins = (figure: Box, labels: readonly Box[], margins: Margins): Margins | null => {
  const left = Math.max(0, ...labels.map((l) => figure.left - l.left));
  const right = Math.max(0, ...labels.map((l) => l.right - figure.right));
  if (left === 0 && right === 0) return null;
  return {
    left: left > 0 ? Math.ceil(margins.left + left + PAD) : margins.left,
    right: right > 0 ? Math.ceil(margins.right + right + PAD) : margins.right,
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
    const fit = (): Margins | null => {
      const svg = plot.element.querySelector("svg");
      if (!svg?.isConnected) return null;
      // The figure can be drawn narrower than its width (max-width: 100%): measure in the figure's own units
      const box = svg.getBoundingClientRect();
      const scale = box.width > 0 ? Number(svg.getAttribute("width") ?? box.width) / box.width : 1;
      const unit = (r: DOMRect): Box => ({ left: (r.left - box.left) * scale, right: (r.right - box.left) * scale });
      const texts = [...svg.querySelectorAll(LABELS)];
      const broken = breakLabels(texts, box.width * LABEL_SHARE);
      const labels = texts.map((t) => unit(t.getBoundingClientRect()));
      const margins = { left: Number(plot.getAttribute("marginLeft") ?? 40), right: Number(plot.getAttribute("marginRight") ?? 20) };
      // Broken labels leave the figure the room they no longer take.
      const spare = broken ? Math.floor(Math.min(...labels.map((l) => l.left)) - PAD) : 0;
      return spare > 1 ? { ...margins, left: margins.left - spare } : fittedMargins(unit(box), labels, margins);
    };
    plot.render = async () => {
      await render();
      const fitted = fit();
      if (fitted) {
        plot.setAttribute("marginLeft", fitted.left, { silent: true });
        plot.setAttribute("marginRight", fitted.right, { silent: true });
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

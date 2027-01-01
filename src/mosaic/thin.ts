// Axis labels can collide at any width. Only thin text marks on narrow figures.

export type Box = { left: number; right: number; top: number; bottom: number };

/** Width threshold in pixels for text marks inside the plot. */
export const THIN_BELOW = 480;
/** Room kept between two labels */
const GAP = 3;

const meets = (a: Box, b: Box): boolean => a.left < b.right + GAP && b.left < a.right + GAP && a.top < b.bottom && b.top < a.bottom;
const middle = (b: Box): number => (b.left + b.right) / 2;
const everyFromLast = (length: number, step: number): number[] => [...Array(length).keys()].filter((i) => (length - 1 - i) % step === 0);

/** Whether the labels, from left to right, stand at even distances, as those of the years of a series do */
export const isSeries = (boxes: readonly Box[]): boolean => {
  const gaps = boxes.slice(1).map((b, i) => middle(b) - middle(boxes[i]));
  return gaps.length > 1 && Math.min(...gaps) > 1 && Math.max(...gaps) - Math.min(...gaps) <= 2;
};

/** The smallest step at which every step-th label, counted from the last, has room */
export const stepOf = (boxes: readonly Box[]): number =>
  boxes.map((_, i) => i + 1).find((step) => {
    const kept = everyFromLast(boxes.length, step).map((i) => boxes[i]);
    return kept.every((b, i) => i === 0 || !meets(kept[i - 1], b));
  }) ?? 1;

/** The labels to keep, by index: none wider than the bar it is written on, and none over one kept before it, from the last */
export const withRoom = (boxes: readonly Box[], bars: readonly Box[]): number[] => {
  const fits = (b: Box): boolean => {
    const [x, y] = [middle(b), (b.top + b.bottom) / 2];
    const bar = bars.find((r) => x > r.left && x < r.right && y > r.top && y < r.bottom);
    return !bar || b.right - b.left <= bar.right - bar.left;
  };
  return boxes.reduceRight<number[]>((kept, b, i) => (fits(b) && kept.every((k) => !meets(boxes[k], b)) ? [i, ...kept] : kept), []);
};

const TICKS = '[aria-label="x-axis tick label"], [aria-label="y-axis tick label"]';
const hidden = new WeakMap<SVGTextElement, string>();

// Use the same spacing calculation down a vertical axis as along a horizontal one.
const transpose = ({ left, right, top, bottom }: Box): Box => ({ left: top, right: bottom, top: left, bottom: right });

/** Measure final glyph positions after layout. Keep the marks, scales and selection targets intact. */
export const thinLabels = (svg: SVGSVGElement): void => {
  const { width } = svg.getBoundingClientRect();
  if (!width) return;
  const narrow = width < THIN_BELOW;
  const elements = [...svg.querySelectorAll(TICKS + ', [aria-label="text"]')].map((g) => ({
    kind: g.getAttribute("aria-label"),
    texts: [...g.querySelectorAll<SVGTextElement>("text")],
  }));
  // A resize can reuse the same SVG. Restore only labels hidden by the previous pass.
  for (const { texts } of elements) for (const el of texts) {
    const display = hidden.get(el);
    if (display === undefined) continue;
    el.style.display = display;
    hidden.delete(el);
  }
  const bars = narrow ? [...svg.querySelectorAll('[aria-label="bar"] rect')].filter((r) => !r.closest("[data-whole]")).map((r) => r.getBoundingClientRect()) : [];
  const groups = elements.filter(({ kind }) => narrow || kind !== "text").map(({ kind, texts }) => {
    const vertical = kind === "y-axis tick label";
    const labels = texts
      .map((el) => {
        const box = el.getBoundingClientRect();
        return { el, box: vertical ? transpose(box) : box };
      })
      .filter(({ box }) => box.right > box.left && box.bottom > box.top)
      .sort((a, b) => middle(a.box) - middle(b.box));
    const boxes = labels.map((l) => l.box);
    return { kind, vertical, labels, boxes, step: isSeries(boxes) ? stepOf(boxes) : undefined };
  });
  // Synchronize text marks with their x series on phones, never with a y axis of the same length.
  const stepFor = (length: number): number => Math.max(...groups.map((g) => (!g.vertical && g.labels.length === length ? (g.step ?? 1) : 1)));
  groups.forEach(({ kind, vertical, labels, boxes, step }) => {
    const indices = step === undefined
      ? withRoom(boxes, kind === "text" ? bars : [])
      : everyFromLast(labels.length, vertical || !narrow ? step : stepFor(labels.length));
    const kept = new Set(indices);
    labels.forEach(({ el }, i) => {
      if (kept.has(i)) return;
      hidden.set(el, el.style.display);
      el.style.display = "none";
    });
  });
};

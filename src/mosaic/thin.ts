// A figure drawn on a phone keeps the labels its author wrote for a wide page, and they run into each other. After a
// plot draws narrow, leave out the labels that have no room, so that the ones left can be read.

export type Box = { left: number; right: number; top: number; bottom: number };

/** A figure narrower than this, in pixels, has its labels thinned out. Wider ones are left as their author sees them. */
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

const GROUPS = '[aria-label="text"], [aria-label="x-axis tick label"]';

/** Hide the labels of a narrow figure that have no room. The labels of one series, on its axis and its marks, are of the same years. */
export const thinLabels = (svg: SVGSVGElement): void => {
  const { width } = svg.getBoundingClientRect();
  if (width === 0 || width >= THIN_BELOW) return;
  const bars = [...svg.querySelectorAll('[aria-label="bar"] rect')].filter((r) => !r.closest("[data-whole]")).map((r) => r.getBoundingClientRect());
  const groups = [...svg.querySelectorAll(GROUPS)].map((g) => {
    const labels = [...g.querySelectorAll<SVGTextElement>("text")]
      .map((el) => ({ el, box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0)
      .sort((a, b) => middle(a.box) - middle(b.box));
    const boxes = labels.map((l) => l.box);
    return { labels, boxes, step: isSeries(boxes) ? stepOf(boxes) : undefined };
  });
  const stepFor = (length: number): number => Math.max(...groups.map((g) => (g.labels.length === length ? (g.step ?? 1) : 1)));
  groups.forEach(({ labels, boxes, step }) => {
    const kept = new Set(step === undefined ? withRoom(boxes, bars) : everyFromLast(labels.length, stepFor(labels.length)));
    labels.forEach(({ el }, i) => !kept.has(i) && (el.style.display = "none"));
  });
};

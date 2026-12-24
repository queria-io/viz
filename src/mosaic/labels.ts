// The values written on bars and at the ends of lines, so that a chart is read without hovering or following the grid.
// They are drawn with the mark itself, from the rows it draws: no query, scale or other mark changes. A plot that has
// text of its own, or several bar or line marks, says what it labels: Queria adds nothing. `"labels": false` on the
// mark turns them off.
import type { Roles } from "../render/themes.js";

type Spec = Record<string, unknown>;
type Channel = { value?: ArrayLike<unknown> };
type Values = { x?: ArrayLike<unknown>; y?: ArrayLike<unknown>; z?: ArrayLike<unknown>; stroke?: ArrayLike<unknown>; channels: Record<string, Channel | undefined> };
type Dimensions = { width: number; marginTop: number; marginRight: number; marginLeft: number };
type Next = (index: ArrayLike<number>, scales: unknown, values: Values, dimensions: Dimensions, context: unknown) => SVGGElement;
type Render = (...args: [...Parameters<Next>, Next]) => SVGGElement;
type Label = { x: number; y: number; text: string; anchor: "start" | "middle" | "end"; fill: string };

export type LabelOptions = { roles: Roles; format: (v: unknown) => string };

const SIZE = 12;
const GAP = 5;
/** Bars thinner than this have no room for a label */
const THIN = 13;
/** More bars or lines than this read as a shape, not as single values */
const MANY_BARS = 40;
const MANY_LINES = 6;
const MARKS = new Set(["barX", "barY", "lineY"]);

const isObject = (v: unknown): v is Spec => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The mark of a plot that gets value labels: its only bar or line, when the plot writes no text and spans no range. A
 * plot without the axis of its values, such as a sparkline, shows a shape.
 */
export const labeledMark = (plot: Spec, entries: readonly unknown[]): Spec | undefined => {
  const marks = entries.filter((e): e is Spec => isObject(e) && typeof e.mark === "string");
  const series = marks.filter((m) => !/^(rule|tick|axis|grid|frame|dot$|circle$)/.test(String(m.mark)));
  const [mark] = series;
  if (series.length !== 1 || !MARKS.has(String(mark.mark)) || mark.labels === false || "render" in mark || "select" in mark) return undefined;
  const value = mark.mark === "barX" ? "x" : "y";
  if ((`${value}Axis` in plot ? plot[`${value}Axis`] : plot.axis) === null) return undefined;
  return value in mark && !(`${value}1` in mark) && !(`${value}2` in mark) ? mark : undefined;
};

/** The width of a text in pixels, without layout: wide characters take a full em, digits and letters part of one. */
export const widthOf = (text: string): number =>
  [...text].reduce((w, c) => w + (/[.,:\s]/.test(c) ? 0.3 : c.charCodeAt(0) < 256 ? 0.6 : 1), 0) * SIZE;

const channelsOf = (color: string): number[] | undefined => {
  const hex = /^#([a-f0-9]{6})$/i.exec(color)?.[1];
  if (hex) return [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(color)?.[1];
  return rgb?.split(/[\s,]+/).slice(0, 3).map(Number);
};

/** Black or white, whichever is easier to read on the color */
export const inkOn = (color: string): string => {
  const rgb = channelsOf(color);
  if (!rgb) return "#1a1a1a";
  const [r, g, b] = rgb.map((c) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (light + 0.05) >= (light + 0.05) / 0.06 ? "#ffffff" : "#1a1a1a";
};

const numberAt = (channel: Channel | undefined, i: number): number | undefined => {
  const v = channel?.value?.[i];
  return typeof v === "number" || typeof v === "bigint" ? Number(v) : undefined;
};

/** The labels of bars: past the end of the bar or, for bars in parts, in the middle of each part that has room. */
const barLabels = (group: SVGGElement, index: ArrayLike<number>, values: Values, size: Dimensions, across: boolean, { roles, format }: LabelOptions): Label[] => {
  const rects = [...group.querySelectorAll("rect")];
  if (rects.length !== index.length || rects.length === 0 || rects.length > MANY_BARS) return [];
  const [from, to] = across ? (["x1", "x2"] as const) : (["y1", "y2"] as const);
  const bars = rects.map((rect, j) => {
    const at = (name: string) => Number(rect.getAttribute(name));
    const [a, b] = [numberAt(values.channels[from], index[j]), numberAt(values.channels[to], index[j])];
    // The parts of a stack are sums: 0.3 comes back as 0.30000000000000004.
    const value = a === undefined || b === undefined ? undefined : Number((b - a).toPrecision(12));
    const text = value === undefined ? "" : format(value);
    const fill = rect.getAttribute("fill") ?? group.getAttribute("fill") ?? "";
    return { x: at("x"), y: at("y"), w: at("width"), h: at("height"), value, text, need: widthOf(text), ink: inkOn(fill) };
  });
  const middle = (b: (typeof bars)[number], fill: string): Label => ({ x: b.x + b.w / 2, y: b.y + b.h / 2, text: b.text, anchor: "middle", fill });
  const shown = bars.filter((b) => b.value !== undefined && b.value !== 0);
  const inParts = new Set(bars.map((b) => (across ? b.y : b.x))).size < bars.length;
  if (inParts) return shown.filter((b) => b.w >= b.need + GAP && b.h >= THIN).map((b) => middle(b, b.ink));
  // One bar each: all of them have a label or none has.
  if (bars.some((b) => (across ? b.h < THIN : b.w < b.need - GAP))) return [];
  const { ink } = roles;
  const labels = shown.flatMap((b): Label[] => {
    const negative = (b.value ?? 0) < 0;
    if (across) {
      const y = b.y + b.h / 2;
      const outside = negative ? b.x - GAP - b.need >= size.marginLeft : b.x + b.w + GAP + b.need <= size.width;
      if (outside) return [{ x: negative ? b.x - GAP : b.x + b.w + GAP, y, text: b.text, anchor: negative ? "end" : "start", fill: ink }];
      return b.w >= b.need + GAP * 2 ? [{ x: negative ? b.x + GAP : b.x + b.w - GAP, y, text: b.text, anchor: negative ? "start" : "end", fill: b.ink }] : [];
    }
    const x = b.x + b.w / 2;
    if (negative) return [{ x, y: b.y + b.h + SIZE - 2, text: b.text, anchor: "middle", fill: ink }];
    if (b.y - SIZE * 1.5 >= SIZE + 4) return [{ x, y: b.y - SIZE / 2 - 3, text: b.text, anchor: "middle", fill: ink }];
    return b.h >= SIZE * 2 ? [{ x, y: b.y + SIZE, text: b.text, anchor: "middle", fill: b.ink }] : [];
  });
  return labels.length === shown.length ? labels : [];
};

type End = { x: number; y: number; text: string; color: string };

/** The last point of each line, with its value */
const lineEnds = (group: SVGGElement, index: ArrayLike<number>, values: Values, { format }: LabelOptions): End[] => {
  const { x, y, z, stroke } = values;
  if (!x || !y) return [];
  const last = Array.from(index).reduce((ends, i) => {
    const key = z?.[i];
    const best = ends.get(key);
    const drawn = numberAt(values.channels.y, i) !== undefined && Number.isFinite(Number(x[i]));
    return drawn && (best === undefined || Number(x[i]) >= Number(x[best])) ? ends.set(key, i) : ends;
  }, new Map<unknown, number>());
  if (last.size > MANY_LINES) return [];
  return [...last.values()].map((i) => ({
    x: Number(x[i]),
    y: Number(y[i]),
    text: format(numberAt(values.channels.y, i)),
    color: String(stroke?.[i] ?? group.getAttribute("stroke") ?? "currentColor"),
  }));
};

/** The labels at the ends of lines: above the point, or below it when another label is there. */
const endLabels = (ends: readonly End[], size: Dimensions, { ink, card }: Roles): Label[] => {
  const taken: number[] = [];
  return [...ends]
    .sort((a, b) => a.y - b.y)
    .flatMap((e): Label[] => {
      const y = [e.y - SIZE, e.y + SIZE + 2].find((at) => at >= SIZE / 2 && taken.every((t) => Math.abs(t - at) >= SIZE + 2));
      if (y === undefined) return [];
      taken.push(y);
      return [{ x: Math.min(e.x + widthOf(e.text) / 2, size.width - 2), y, text: e.text, anchor: "end", fill: ink }];
    });
};

const draw = (group: SVGGElement, labels: readonly Label[], ends: readonly End[], { ink, card }: Roles): void => {
  if (labels.length + ends.length === 0) return;
  const make = (name: string, attributes: Record<string, string | number>): SVGElement => {
    const el = group.ownerDocument.createElementNS("http://www.w3.org/2000/svg", name);
    Object.entries(attributes).forEach(([k, v]) => el.setAttribute(k, String(v)));
    return el;
  };
  // Plot moves the group of each facet into its place with a transform: the labels of a facet go with it.
  const place = group.getAttribute("transform");
  const layer = make("g", { "aria-label": "value label", "font-size": SIZE, "pointer-events": "none", "font-variant": "tabular-nums", ...(place && { transform: place }) });
  layer.append(
    ...ends.map((e) => make("circle", { cx: e.x, cy: e.y, r: 3.5, fill: e.color })),
    ...labels.map(({ x, y, text, anchor, fill }) => {
      // An outline in the page's color keeps a label apart from the line it is next to.
      const outline: Record<string, string | number> = ends.length > 0 ? { stroke: card, "stroke-width": 3, "stroke-linejoin": "round", "paint-order": "stroke" } : {};
      const el = make("text", { x, y, dy: "0.35em", "text-anchor": anchor, fill, ...outline });
      el.textContent = text;
      return el;
    }),
  );
  group.after(layer);
};

/** The render option of a mark that writes its values. */
export const labelRender =
  (mark: Spec, options: LabelOptions): Render =>
  (index, scales, values, dimensions, context, next) => {
    const group = next(index, scales, values, dimensions, context);
    const ends = mark.mark === "lineY" ? lineEnds(group, index, values, options) : [];
    const labels = mark.mark === "lineY" ? endLabels(ends, dimensions, options.roles) : barLabels(group, index, values, dimensions, mark.mark === "barX", options);
    // Mosaic finds the rows of a mark by its place in the figure, right after Plot has drawn it: the labels come after.
    queueMicrotask(() => draw(group, labels, ends, options.roles));
    return group;
  };

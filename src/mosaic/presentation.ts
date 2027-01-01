import { amountOf, measureOf } from "./numbers.js";
import { LINES, colorsByColumn } from "./paint.js";
import { isColor } from "./signs.js";
import { tipOptions } from "./tip.js";
import type { LookOptions } from "./theme.js";

type Spec = Record<string, unknown>;
const isObject = (v: unknown): v is Spec => typeof v === "object" && v !== null && !Array.isArray(v);

/** Whether a mark can show its values on hover: not text, rules, ticks, axes and the like. */
const canTip = (e: unknown): e is Spec =>
  isObject(e) && typeof e.mark === "string" && e.mark !== "text" && !/^(rule|tick|axis|grid|frame|graticule|sphere|image|geo$)/.test(e.mark);
/**
 * The tip of the first mark that can show one, when no mark of the plot sets tip: one tip a plot, so a line and the
 * dots on it do not show two. Lines and areas by the nearest x, the rest by the pointer.
 */
export const tipAt = (entries: unknown[], plot: Spec, options: LookOptions) => {
  const at = entries.some((e) => isObject(e) && "tip" in e) ? -1 : entries.findIndex(canTip);
  return (i: number, e: Spec): Spec => {
    if (i !== at && !e.tip) return {};
    if (typeof e.tip === "string" && e.tip.startsWith("$")) return {};
    const line = i === at && (LINES.has(String(e.mark)) || e.mark === "areaY");
    return { tip: { ...(line && { pointer: "x" }), ...tipOptions(plot, e, options) } };
  };
};
/** Lines join their rows along x (y for lineX), whatever order the query returns them in, unless the spec sets sort. */
export const sortOf = (e: Spec): Spec =>
  !LINES.has(String(e.mark)) || "sort" in e ? {} : { sort: { channel: e.mark === "lineX" ? "y" : "x" } };
/** Marks Plot stacks when they set y (x for barX, rectX and areaX) without y1 and y2. */
const STACKED = new Set(["barX", "barY", "rectX", "rectY", "areaX", "areaY"]);
/**
 * Stacked marks that color by a column stack in the order of its values, as the legend lists them, unless the spec
 * sets order. Plot would stack in the order of the rows, which can change from one bar to the next.
 */
export const orderOf = (e: Spec): Spec => (!STACKED.has(String(e.mark)) || "order" in e || !colorsByColumn(e) ? {} : { order: "z" });
/**
 * Ticks of an x axis in Japanese: dates as Plot writes them in English, with 月 and 年 (1 / 12月 under the first day
 * of a month, 12月 / 2026年 under the first month of a year, 9:00 / 12月8日 under the first time of a day), and numbers
 * as Plot writes them. A log scale formats each tick alone, without the list of ticks.
 */
export const jaTicks = (v: unknown, i = 0, ticks: unknown[] = []): string => {
  if (!(v instanceof Date)) {
    if (typeof v !== "number") return v === null || v === undefined ? "" : String(v);
    // Years as written, as Plot does
    const years = ticks.length > 0 && ticks.every((t) => typeof t === "number" && Number.isInteger(t) && t >= 1000 && t < 3000);
    return years ? String(v) : new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 6 }).format(v);
  }
  const dates = ticks.filter((t): t is Date => t instanceof Date);
  const prev = i > 0 ? (ticks[i - 1] as Date | undefined) : undefined;
  const date = `${v.getUTCMonth() + 1}月${v.getUTCDate()}日`;
  if (dates.some((d) => d.getUTCHours() !== 0 || d.getUTCMinutes() !== 0)) {
    const time = `${v.getUTCHours()}:${String(v.getUTCMinutes()).padStart(2, "0")}`;
    return prev instanceof Date && prev.toISOString().slice(0, 10) === v.toISOString().slice(0, 10) ? time : `${time}\n${date}`;
  }
  const year = `${v.getUTCFullYear()}年`;
  const month = `${v.getUTCMonth() + 1}月`;
  if (dates.every((d) => d.getUTCMonth() === 0 && d.getUTCDate() === 1)) return year;
  if (dates.every((d) => d.getUTCDate() === 1))
    return prev instanceof Date && prev.getUTCFullYear() === v.getUTCFullYear() ? month : `${month}\n${year}`;
  const day = `${v.getUTCDate()}`;
  return prev instanceof Date && prev.getUTCMonth() === v.getUTCMonth() ? day : `${day}\n${month}`;
};

/**
 * Room under the x axis for two lines of tick labels (6 over 12月) and the axis' label. Plot puts the label at the bottom edge of the figure, 30px below the axis by
 * default, where two lines of 14px tick labels (6 over 12月) and the label touch.
 */
const bottomMargin = (spec: Spec): Spec =>
  "marginBottom" in spec || spec.xAxis === "top" || spec.xAxis === null ? {} : spec.xLabel !== null ? { marginBottom: 48 } : measureOf(spec) === "y" ? { marginBottom: 40 } : {};

const hasFacets = (spec: Spec): boolean => (spec.plot as unknown[]).some((e) => isObject(e) && ("fx" in e || "fy" in e));

/**
 * The axes as a reader needs them, where the spec says nothing: amounts in short form, and no label that only repeats
 * the name of a column, such as "year" under years or "name" beside names.
 */
const axesOf = (spec: Spec, locale?: string, amounts = true): Spec => {
  const measure = measureOf(spec);
  if (!measure) return {};
  const other = measure === "x" ? "y" : "x";
  const columns = (spec.plot as unknown[]).flatMap((e) => (isObject(e) && typeof e.mark === "string" ? [e[other], e[`${other}1`]] : [])).filter((v) => v !== undefined);
  const plain = columns.length > 0 && columns.every((c) => typeof c === "string" && /^[a-z][a-z0-9_]*$/.test(c));
  return {
    ...(amounts && !(`${measure}TickFormat` in spec) && { [`${measure}TickFormat`]: amountOf(locale, 6) }),
    ...(plain && !(`${other}Label` in spec) && { [`${other}Label`]: null }),
    // The label of the y axis stands above its top tick. Without one, the figure starts right under its title.
    ...(!("marginTop" in spec) && spec.xAxis !== "top" && !("facetMarginTop" in spec) && !hasFacets(spec) && { marginTop: measure === "y" && spec.yLabel !== null ? 34 : 10 }),
  };
};

/**
 * The plot's entries with a color legend when a mark colors by a column and the plot has no legend of its own. Colors
 * drawn as written (an identity scale) name nothing, so they get none.
 */
export const withLegend = (spec: Spec, entries: unknown[]): unknown[] =>
  spec.colorScale === "identity" || entries.some((e) => isObject(e) && "legend" in e) || !entries.some(colorsByColumn) ? entries : [...entries, { legend: "color" }];

/**
 * The name of the colors on hover and in a ramp legend: the column the marks color by, as for x and y. Plot would
 * write "fill" or "stroke". Left out when marks color by different columns or the spec names it.
 */
export const colorLabel = (spec: Spec): Spec => {
  const columns = new Set(
    (spec.plot as unknown[]).filter(colorsByColumn).flatMap((e) => (["fill", "stroke"] as const).map((k) => (e as Spec)[k]).filter((v) => typeof v === "string" && !isColor(v))),
  );
  return "colorLabel" in spec || columns.size !== 1 ? {} : { colorLabel: [...columns][0] };
};

export function axisDefaults(spec: Spec, locale?: string, amounts = true): Spec {
  const axes = axesOf(spec, locale, amounts);
  return {
    ...(locale?.startsWith("ja") && !("xTickFormat" in spec) && measureOf(spec) !== "x" ? { xTickFormat: jaTicks } : {}),
    ...axes,
    ...bottomMargin({ ...axes, ...spec }),
  };
}

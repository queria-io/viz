// Queria's look for Mosaic specs, laid over the spec before Mosaic reads it: blue marks with their values, gray for what is
// not highlighted, light to dark blue for amounts and red to blue around 0 for signs, the page's font, and number formats by name. Offset bar labels in dark charts get a contrast check.
import { amountOf, labelFormat, measureOf, withFormats } from "./numbers.js";
import { LINES, colorsByColumn, paintDefaults, paintMarks, withRoles } from "./paint.js";
import type { Tone } from "../render/look.js";
export { formatOf } from "./numbers.js";
export { withRoles } from "./paint.js";
export { FORMATS, type FormatName } from "./formats.js";
import { type Theme, themeOf } from "../render/themes.js";
import { tipOptions } from "./tip.js";
import { isColor } from "./signs.js";
import { labeledMark, labelRender } from "./labels.js";

type Spec = Record<string, unknown>;

/** Whether a mark can show its values on hover: not text, rules, ticks, axes and the like. */
const canTip = (e: unknown): e is Spec =>
  isObject(e) && typeof e.mark === "string" && e.mark !== "text" && !/^(rule|tick|axis|grid|frame|graticule|sphere|image|geo$)/.test(e.mark);
/**
 * The tip of the first mark that can show one, when no mark of the plot sets tip: one tip a plot, so a line and the
 * dots on it do not show two. Lines and areas by the nearest x, the rest by the pointer.
 */
const tipAt = (entries: unknown[], plot: Spec, options: LookOptions) => {
  const at = entries.some((e) => isObject(e) && "tip" in e) ? -1 : entries.findIndex(canTip);
  return (i: number, e: Spec): Spec => {
    if (i !== at && !e.tip) return {};
    if (typeof e.tip === "string" && e.tip.startsWith("$")) return {};
    const line = i === at && (LINES.has(String(e.mark)) || e.mark === "areaY");
    return { tip: { ...(line && { pointer: "x" }), ...tipOptions(plot, e, options) } };
  };
};
/** Lines join their rows along x (y for lineX), whatever order the query returns them in, unless the spec sets sort. */
const sortOf = (e: Spec): Spec =>
  !LINES.has(String(e.mark)) || "sort" in e ? {} : { sort: { channel: e.mark === "lineX" ? "y" : "x" } };
/** Marks Plot stacks when they set y (x for barX, rectX and areaX) without y1 and y2. */
const STACKED = new Set(["barX", "barY", "rectX", "rectY", "areaX", "areaY"]);
/**
 * Stacked marks that color by a column stack in the order of its values, as the legend lists them, unless the spec
 * sets order. Plot would stack in the order of the rows, which can change from one bar to the next.
 */
const orderOf = (e: Spec): Spec => (!STACKED.has(String(e.mark)) || "order" in e || !colorsByColumn(e) ? {} : { order: "z" });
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

const isObject = (v: unknown): v is Spec => typeof v === "object" && v !== null && !Array.isArray(v);

export type LookOptions = { title?: string; tone?: Tone; font?: string; locale?: string; theme?: Theme };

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
const axesOf = (spec: Spec, locale?: string): Spec => {
  const measure = measureOf(spec);
  if (!measure) return {};
  const other = measure === "x" ? "y" : "x";
  const columns = (spec.plot as unknown[]).flatMap((e) => (isObject(e) && typeof e.mark === "string" ? [e[other], e[`${other}1`]] : [])).filter((v) => v !== undefined);
  const plain = columns.length > 0 && columns.every((c) => typeof c === "string" && /^[a-z][a-z0-9_]*$/.test(c));
  return {
    ...(!(`${measure}TickFormat` in spec) && { [`${measure}TickFormat`]: amountOf(locale, 6) }),
    ...(plain && !(`${other}Label` in spec) && { [`${other}Label`]: null }),
    // The label of the y axis stands above its top tick. Without one, the figure starts right under its title.
    ...(!("marginTop" in spec) && spec.xAxis !== "top" && !("facetMarginTop" in spec) && !hasFacets(spec) && { marginTop: measure === "y" && spec.yLabel !== null ? 34 : 10 }),
  };
};

/** A plot's marks and interactors in Queria's look. */
const lookOfPlot = (plot: Spec, entries: unknown[], options: LookOptions): unknown[] => {
  const { tone = "light", locale, theme = themeOf(undefined, tone) } = options;
  const tipOf = tipAt(entries, plot, options);
  const labeled = labeledMark(plot, entries);
  const measure = plot[labeled?.mark === "barX" ? "xTickFormat" : "yTickFormat"];
  const format = labelFormat(measure, labeled?.offset === "normalize", locale);
  return paintMarks(plot, entries, theme, tone, (entry, i) => {
    const { labels: _, ...e } = entry;
    return {
      ...sortOf(e), ...orderOf(e), ...withFormats(e, locale), ...tipOf(i, e),
      ...(entry === labeled && { render: labelRender(e, { roles: theme.roles, format }) }),
    };
  });
};


/**
 * The plot's entries with a color legend when a mark colors by a column and the plot has no legend of its own. Colors
 * drawn as written (an identity scale) name nothing, so they get none.
 */
const withLegend = (spec: Spec, entries: unknown[]): unknown[] =>
  spec.colorScale === "identity" || entries.some((e) => isObject(e) && "legend" in e) || !entries.some(colorsByColumn) ? entries : [...entries, { legend: "color" }];

/**
 * The name of the colors on hover and in a ramp legend: the column the marks color by, as for x and y. Plot would
 * write "fill" or "stroke". Left out when marks color by different columns or the spec names it.
 */
const colorLabel = (spec: Spec): Spec => {
  const columns = new Set(
    (spec.plot as unknown[]).filter(colorsByColumn).flatMap((e) => (["fill", "stroke"] as const).map((k) => (e as Spec)[k]).filter((v) => typeof v === "string" && !isColor(v))),
  );
  return "colorLabel" in spec || columns.size !== 1 ? {} : { colorLabel: [...columns][0] };
};

/**
 * The spec in Queria's look. Plots get marks in the colors of the theme with their values written on them, a legend for colors by a
 * column, amounts in short form, the page's font and muted axes;
 * formats named by FORMATS become functions; the map component becomes the input Queria draws it with.
 */
export const withLook = (named: Spec, options: LookOptions = {}): Spec => {
  const { tone = "light", font = "system-ui, sans-serif", locale, theme = themeOf(undefined, tone) } = options;
  const spec = withRoles(named, theme.roles) as Spec;
  if (Array.isArray(spec.plot)) {
    const axes = axesOf(spec, locale);
    const paint = paintDefaults(spec, theme, tone, font);
    return {
      ...paint.defaults, ...colorLabel(spec),
      ...(locale?.startsWith("ja") && !("xTickFormat" in spec) ? { xTickFormat: jaTicks } : {}),
      ...axes, ...bottomMargin({ ...axes, ...spec }), ...withFormats(spec, locale),
      ...paint.attributes, plot: [...paint.marks, ...withLegend(spec, lookOfPlot(spec, spec.plot, options))],
    };
  }
  if (Array.isArray(spec.map)) {
    const { map, ...attributes } = spec;
    return { input: "queriaMap", entries: map, ...attributes };
  }
  for (const key of ["hconcat", "vconcat"] as const)
    if (Array.isArray(spec[key])) return { ...spec, [key]: (spec[key] as unknown[]).map((s) => (isObject(s) ? withLook(s, { ...options, title: undefined }) : s)) };
  return spec;
};

/** The data a spec reads with "from", at any depth. */
export const fromNames = (spec: unknown): Set<string> => {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (isObject(v)) {
      if (typeof v.from === "string") out.add(v.from);
      // Rows given in place of a table are values: a "from" column in them names no data.
      for (const [k, x] of Object.entries(v)) if (!(k === "data" && Array.isArray(x))) walk(x);
    }
  };
  walk(spec);
  return out;
};

/** Whether the SQL of a data definition reads the table `name` */
export const readsName = (d: Spec, name: string): boolean => {
  if (typeof d.query !== "string") return false;
  // DuckDB matches names without regard to case, quoted or not.
  const bare = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const quoted = `"${bare.replaceAll('"', '""')}"`;
  return new RegExp(`(^|[^A-Za-z0-9_."])(${quoted}|${bare}(?=$|[^A-Za-z0-9_"]))`, "i").test(d.query);
};

/**
 * The names in the order the tables are made: each after the data its SQL reads, and otherwise in the order they are
 * defined. A document may define a data before the data it reads.
 */
const inReadOrder = (data: Readonly<Record<string, Spec>>, names: readonly string[]): string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (n: string): void => {
    if (seen.has(n)) return;
    seen.add(n);
    names.filter((other) => other !== n && readsName(data[n], other)).forEach(visit);
    out.push(n);
  };
  names.forEach(visit);
  return out;
};

/** The data whose SQL reads `name`, directly or through other data, each after the data it reads */
export const readersOf = (data: Readonly<Record<string, Spec>>, name: string): string[] => {
  const found = new Set<string>([name]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [n, d] of Object.entries(data))
      if (!found.has(n) && [...found].some((f) => readsName(d, f))) {
        found.add(n);
        grew = true;
      }
  }
  return inReadOrder(data, Object.keys(data).filter((n) => n !== name && found.has(n)));
};

/**
 * The data definitions the specs read, and the ones those read in their SQL, each after the data it reads. Data
 * that nothing reads (such as SQL that checks a figure in the text) is not made into a table.
 */
export const usedData = (data: Readonly<Record<string, Spec>>, specs: readonly unknown[]): Record<string, Spec> => {
  const names = Object.keys(data);
  const used = new Set(specs.flatMap((s) => [...fromNames(s)]).filter((n) => n in data));
  // Data whose SQL names a used data is read by it: add until nothing changes.
  let grew = true;
  while (grew) {
    grew = false;
    for (const n of [...used]) {
      for (const other of names)
        if (!used.has(other) && readsName(data[n], other)) {
          used.add(other);
          grew = true;
        }
    }
  }
  return Object.fromEntries(inReadOrder(data, names.filter((n) => used.has(n))).map((n) => [n, data[n]]));
};

/** A short, stable name for a value: the same data gets the same schema, so recorded answers match. */
export const hashOf = (text: string): string => {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36).padStart(7, "0") + (h1 >>> 0).toString(36).padStart(7, "0");
};

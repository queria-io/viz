// Queria's look for Mosaic specs, laid over the spec before Mosaic reads it: blue marks with their values, gray for what is
// not highlighted, light to dark blue for amounts and red to blue around 0 for signs, the page's font, and number formats by name. Offset bar labels in dark charts get a contrast check.
import { DIVERGING, mix } from "../mosaic-map/palette.js";
import { TONES, type Tone } from "../render/look.js";
import { type Theme, themeOf } from "../render/themes.js";
import { tipOptions } from "./tip.js";
import { isColor } from "./signs.js";
import { labeledMark, labelRender } from "./labels.js";

type Spec = Record<string, unknown>;

/**
 * Number formats a spec names in place of a function, such as "xTickFormat": "ja-compact". JSON cannot hold a
 * function, so the name stands for one.
 * - ja-compact: 1.3万, 2.5億 (Japanese short scale), numbers under 10,000 in full
 * - compact: the page's language, as 13K and 2.5B in English
 * - percent: 0.125 as 12.5%
 * - abs-ja-compact, abs-compact, abs-percent: the same without the sign, such as for the left half of a population
 *   pyramid drawn below 0
 */
export const FORMATS = ["ja-compact", "compact", "percent", "abs-ja-compact", "abs-compact", "abs-percent"] as const;
export type FormatName = (typeof FORMATS)[number];

/** The function a format name stands for. Values that are not numbers are written as they are. */
export const formatOf = (format: FormatName, locale?: string): ((v: unknown) => string) => {
  const abs = format.startsWith("abs-");
  const name = abs ? format.slice(4) : format;
  const nf =
    name === "percent"
      ? new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 })
      : new Intl.NumberFormat(name === "ja-compact" ? "ja-JP" : locale, { notation: "compact", maximumSignificantDigits: 3 });
  const full = new Intl.NumberFormat(name === "ja-compact" ? "ja-JP" : locale, { maximumFractionDigits: 2, useGrouping: abs });
  return (v) => {
    if (typeof v !== "number" && typeof v !== "bigint") return v === null || v === undefined ? "" : String(v);
    const n = abs ? Math.abs(Number(v)) : Number(v);
    // Years and other numbers under 10,000 stay as written.
    return name !== "percent" && Math.abs(n) < 10000 ? full.format(n) : nf.format(n);
  };
};

/**
 * How amounts are written when the spec names no format: 1405万 on a Japanese page and 14.05M on an English one, and
 * numbers under 10,000 in full.
 */
const amountOf = (locale: string | undefined, digits: number): ((v: unknown) => string) => {
  const short = new Intl.NumberFormat(locale, { notation: "compact", maximumSignificantDigits: digits });
  const full = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  return (v) => {
    if (typeof v !== "number" && typeof v !== "bigint") return v === null || v === undefined ? "" : String(v);
    return (Math.abs(Number(v)) < 10000 ? full : short).format(v);
  };
};

/** How a value is written on its mark: as the axis is, with a digit more than the axis has room for. */
const labelFormat = (format: unknown, normalized: boolean, locale?: string): ((v: unknown) => string) => {
  if (format === "percent" || format === "abs-percent") return formatOf(format, locale);
  if (normalized) return formatOf("percent", locale);
  const write = amountOf(format === "ja-compact" || format === "abs-ja-compact" ? "ja-JP" : locale, 4);
  return typeof format === "string" && format.startsWith("abs-") ? (v) => write(typeof v === "number" ? Math.abs(v) : v) : write;
};

const isFormat = (v: unknown): v is FormatName => typeof v === "string" && (FORMATS as readonly string[]).includes(v);

/** Plot attributes and mark options that take a format. */
const FORMAT_KEY = /(TickFormat|^tickFormat|^format)$/;

/** Marks drawn with lines: their color is the stroke. */
const STROKED = new Set([
  "line", "lineX", "lineY", "ruleX", "ruleY", "tickX", "tickY", "link", "arrow", "vector", "vectorX", "vectorY", "spike",
  "regressionY", "contour", "delaunayLink", "delaunayMesh", "hull", "voronoiMesh", "densityX", "densityY",
]);
/** Marks that draw a line through the rows, drawn 2px wide unless the spec sets strokeWidth. */
const LINES = new Set(["line", "lineX", "lineY", "regressionY"]);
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
/** Marks the look leaves as Plot draws them. */
const KEEP = /^(axis|grid|frame|graticule|sphere|image|geo$)/;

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

/** Formats named in the values of an object, replaced by their functions. */
const withFormats = (o: Spec, locale?: string): Spec =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, FORMAT_KEY.test(k) && isFormat(v) ? formatOf(v, locale) : v]));

/**
 * The colors of numbers, as the map colors them: light to dark blue, or red below 0 and blue above on a diverging
 * scale ("colorScale": "diverging" or "colorPivot"). Plot reads interpolate only for numbers, so categories keep
 * Plot's colors. A spec that sets its own colors keeps them.
 */
const numberColors = (spec: Spec, { ramp }: Theme): Spec => {
  if (["colorScheme", "colorRange", "colorInterpolate"].some((k) => k in spec) || spec.colorScale === "identity") return {};
  const diverging = "colorPivot" in spec || (typeof spec.colorScale === "string" && spec.colorScale.startsWith("diverging"));
  const stops = diverging ? DIVERGING : ramp;
  return { colorInterpolate: (t: number) => mix(stops, Math.min(1, Math.max(0, t))) };
};

/**
 * Room under the x axis for two lines of tick labels (6 over 12月) and the axis' label. Plot puts the label at the bottom edge of the figure, 30px below the axis by
 * default, where two lines of 14px tick labels (6 over 12月) and the label touch.
 */
const bottomMargin = (spec: Spec): Spec =>
  "marginBottom" in spec || spec.xAxis === "top" || spec.xAxis === null ? {} : spec.xLabel !== null ? { marginBottom: 48 } : measureOf(spec) === "y" ? { marginBottom: 40 } : {};

/**
 * Faint lines at the ticks of the value axis, so a value can be read off it: x for barX, rectX, areaX, lineX and dotX, y
 * otherwise. None when the spec sets a grid or draws cells, rasters or shapes, which cover the plot.
 */
const gridOf = (spec: Spec): Spec => {
  if ("grid" in spec || "yGrid" in spec || "xGrid" in spec || !Array.isArray(spec.plot)) return {};
  const marks = spec.plot.flatMap((e) => (isObject(e) && typeof e.mark === "string" ? [e.mark] : []));
  if (marks.some((m) => /^(cell|raster|heatmap|contour|density$|geo|hexagon)/.test(m))) return {};
  return marks.some((m) => /^(barX|rectX|areaX|lineX|dotX)$/.test(m)) ? { xGrid: true } : { yGrid: true };
};

/**
 * What a theme draws behind the marks: a panel, and grid lines in its color. Plot draws the grid of `yGrid: true` under
 * every mark, where the panel would cover it, so the grid is a mark over the panel. A figure without axes, such as a
 * sparkline, has neither.
 */
const groundOf = (spec: Spec, { panel, grid }: Theme): { marks: Spec[]; attributes: Spec } => {
  if ((!panel && !grid) || spec.axis === null || (spec.xAxis === null && spec.yAxis === null)) return { marks: [], attributes: {} };
  const lines = (["x", "y"] as const).filter((k) => (spec[`${k}Grid`] ?? spec.grid) === true);
  return {
    marks: [...(panel ? [{ mark: "frame", fill: panel, stroke: "none" }] : []), ...lines.map((k) => ({ mark: k === "x" ? "gridX" : "gridY", stroke: grid, strokeOpacity: 1 }))],
    attributes: { ...("grid" in spec && { grid: false }), ...Object.fromEntries(lines.map((k) => [`${k}Grid`, false])) },
  };
};

// Only correct fixed dark ink on offset labels outside bars. Text placed on
// top of a mark may need dark ink even when the page is dark.
const darkInk = (fill: unknown): boolean => {
  if (typeof fill !== "string") return false;
  if (fill.toLowerCase() === "black") return true;
  if (!/^#([a-f0-9]{3}|[a-f0-9]{6})$/i.test(fill)) return false;
  const hex = fill.length === 4 ? fill.slice(1).replace(/./g, "$&$&") : fill.slice(1);
  const rgb = Number.parseInt(hex, 16);
  return 0.2126 * (rgb >> 16) + 0.7152 * ((rgb >> 8) & 255) + 0.0722 * (rgb & 255) < 100;
};

/** Marks that measure along one axis, and lay out names or time along the other */
const MEASURED = /^(bar|rect|area|line)([XY])$/;

/** The axis a plot measures along, when its marks agree on one */
const measureOf = (spec: Spec): "x" | "y" | undefined => {
  const axes = new Set((spec.plot as unknown[]).flatMap((e) => (isObject(e) ? (MEASURED.exec(String(e.mark))?.[2] ?? []) : [])));
  return axes.size === 1 ? (axes.has("X") ? "x" : "y") : undefined;
};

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
  const { fg, base } = TONES[tone];
  const { main, quiet } = theme.roles;
  // Series have the main color, and gray next to marks colored by a column. A highlight grays what is not selected.
  const markBefore = (i: number): number => {
    for (let j = i - 1; j >= 0; j--) if (isObject(entries[j]) && typeof (entries[j] as Spec).mark === "string") return j;
    return -1;
  };
  const tipOf = tipAt(entries, plot, options);
  const outside = (text: Spec) => tone === "dark" && !plot.style && entries.some((m) => {
    if (!isObject(m) || m.x !== text.x || m.y !== text.y) return false;
    return (m.mark === "barX" && Number(text.dx) > 0) || (m.mark === "barY" && Number(text.dy) < 0);
  });
  const highlighted = new Set(entries.flatMap((e, i) => (isObject(e) && e.select === "highlight" ? [markBefore(i)] : [])));
  const grouped = entries.some(colorsByColumn);
  const labeled = labeledMark(plot, entries);
  const measure = plot[labeled?.mark === "barX" ? "xTickFormat" : "yTickFormat"];
  const format = labelFormat(measure, labeled?.offset === "normalize", locale);
  return entries.map((entry, i) => {
    if (!isObject(entry)) return entry;
    const { labels: _, ...e } = entry;
    if (typeof e.mark === "string") {
      // Plot's 1.5px lines read thin at a dashboard's size
      const mark = { ...(LINES.has(e.mark) && !("strokeWidth" in e) ? { strokeWidth: theme.lineWidth } : {}), ...sortOf(e), ...orderOf(e), ...withFormats(e, locale), ...tipOf(i, e), ...(entry === labeled && { render: labelRender(e, { roles: theme.roles, format }) }) };
      if (e.mark === "text" && !e.stroke && darkInk(e.fill) && outside(e)) return { ...mark, fill: fg };
      if (KEEP.test(e.mark) || "fill" in e || "stroke" in e) return mark;
      if (e.mark === "text") return { ...mark, fill: fg };
      const series = !/^(rule|tick|link|arrow|vector|spike)/.test(e.mark);
      const color = highlighted.has(i) || (series && !grouped) ? main : base;
      return STROKED.has(e.mark) ? { ...mark, stroke: color } : { ...mark, fill: color };
    }
    if (e.select === "highlight") {
      const own = Object.keys(e).some((k) => k !== "select" && k !== "by");
      const mark = entries[markBefore(i)];
      const stroked = isObject(mark) && typeof mark.mark === "string" && STROKED.has(mark.mark);
      return own ? e : { ...e, [stroked ? "stroke" : "fill"]: quiet };
    }
    return e;
  });
};

/** Whether a mark colors by a column, as `"fill": "medium"` does, and not with a color such as `"fill": "#7846be"`. */
const colorsByColumn = (e: unknown): boolean =>
  isObject(e) && typeof e.mark === "string" && (["fill", "stroke"] as const).some((k) => typeof e[k] === "string" && !isColor(e[k]));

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
 * The colors named by role, "var(--queria-main)" or "var(--queria-main, #3460fb)", as the colors of the theme. They are
 * written into the spec, so that images of a plot have them too. Rows given in place of a table are left as they are.
 */
export const withRoles = (v: unknown, roles: Theme["roles"]): unknown => {
  if (typeof v === "string") {
    const role = /^var\(--queria-([a-z-]+)\s*(,.*)?\)$/.exec(v.trim())?.[1];
    return role !== undefined && role in roles ? roles[role as keyof typeof roles] : v;
  }
  if (Array.isArray(v)) return v.map((x) => withRoles(x, roles));
  return isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "data" ? x : withRoles(x, roles)])) : v;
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
    const ground = groundOf({ ...gridOf(spec), ...spec }, theme);
    const style = { fontFamily: font, fontSize: "14px", color: TONES[tone].muted, background: "transparent" };
    return { ...numberColors(spec, theme), ...colorLabel(spec), ...(locale?.startsWith("ja") && !("xTickFormat" in spec) ? { xTickFormat: jaTicks } : {}), ...axes, ...bottomMargin({ ...axes, ...spec }), ...gridOf(spec), ...withFormats(spec, locale), ...ground.attributes, style: isObject(spec.style) ? { ...style, ...spec.style } : (spec.style ?? style), plot: [...ground.marks, ...withLegend(spec, lookOfPlot(spec, spec.plot, options))] };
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

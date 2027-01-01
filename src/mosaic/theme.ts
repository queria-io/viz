// Queria's look for Mosaic specs, laid over the spec before Mosaic reads it: blue marks with their values, gray for what is
// not highlighted, light to dark blue for amounts and red to blue around 0 for signs, the page's font, and number formats by name. Offset bar labels in dark charts get a contrast check.
import { labelFormat, withFormats } from "./numbers.js";
import { paintDefaults, paintMarks, withRoles } from "./paint.js";
import type { Tone } from "../render/look.js";
export { formatOf } from "./numbers.js";
export { withRoles } from "./paint.js";
export { FORMATS, type FormatName } from "./formats.js";
import { type Theme, themeOf } from "../render/themes.js";
import { axisDefaults, colorLabel, orderOf, sortOf, tipAt, withLegend } from "./presentation.js";
export { jaTicks } from "./presentation.js";
import { labeledMark, labelRender } from "./labels.js";

type Spec = Record<string, unknown>;

const isObject = (v: unknown): v is Spec => typeof v === "object" && v !== null && !Array.isArray(v);

export type LookOptions = { title?: string; tone?: Tone; font?: string; locale?: string; theme?: Theme };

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
 * The spec in Queria's look. Plots get marks in the colors of the theme with their values written on them, a legend for colors by a
 * column, amounts in short form, the page's font and muted axes;
 * formats named by FORMATS become functions; the map component becomes the input Queria draws it with.
 */
export const withLook = (named: Spec, options: LookOptions = {}): Spec => {
  const { tone = "light", font = "system-ui, sans-serif", locale, theme = themeOf(undefined, tone) } = options;
  const spec = withRoles(named, theme.roles) as Spec;
  if (Array.isArray(spec.plot)) {
    const paint = paintDefaults(spec, theme, tone, font);
    return {
      ...paint.defaults, ...colorLabel(spec),
      ...axisDefaults(spec, locale), ...withFormats(spec, locale),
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

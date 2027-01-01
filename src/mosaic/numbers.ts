import { FORMAT_KEY, isFormat, type FormatName } from "./formats.js";

type Spec = Record<string, unknown>;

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
export const amountOf = (locale: string | undefined, digits: number): ((v: unknown) => string) => {
  const short = new Intl.NumberFormat(locale, { notation: "compact", maximumSignificantDigits: digits });
  const full = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  return (v) => {
    if (typeof v !== "number" && typeof v !== "bigint") return v === null || v === undefined ? "" : String(v);
    return (Math.abs(Number(v)) < 10000 ? full : short).format(v);
  };
};

/** How a value is written on its mark: as the axis is, with a digit more than the axis has room for. */
export const labelFormat = (format: unknown, normalized: boolean, locale?: string): ((v: unknown) => string) => {
  if (format === "percent" || format === "abs-percent") return formatOf(format, locale);
  if (normalized) return formatOf("percent", locale);
  const write = amountOf(format === "ja-compact" || format === "abs-ja-compact" ? "ja-JP" : locale, 4);
  return typeof format === "string" && format.startsWith("abs-") ? (v) => write(typeof v === "number" ? Math.abs(v) : v) : write;
};

/** Formats named in the values of an object, replaced by their functions. */
export const withFormats = (o: Spec, locale?: string): Spec =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, FORMAT_KEY.test(k) && isFormat(v) ? formatOf(v, locale) : v]));

const isObject = (v: unknown): v is Spec => typeof v === "object" && v !== null && !Array.isArray(v);

/** Marks that measure along one axis, and lay out names or time along the other */
const MEASURED = /^(bar|rect|area|line)([XY])$/;

/** The axis a plot measures along, when its marks agree on one */
export const measureOf = (spec: Spec): "x" | "y" | undefined => {
  const axes = new Set((spec.plot as unknown[]).flatMap((e) => (isObject(e) ? (MEASURED.exec(String(e.mark))?.[2] ?? []) : [])));
  return axes.size === 1 ? (axes.has("X") ? "x" : "y") : undefined;
};

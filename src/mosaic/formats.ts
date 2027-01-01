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

export const isFormat = (v: unknown): v is FormatName => typeof v === "string" && (FORMATS as readonly string[]).includes(v);

/** Plot attributes and mark options that take a format. */
export const FORMAT_KEY = /(TickFormat|^tickFormat|^format)$/;

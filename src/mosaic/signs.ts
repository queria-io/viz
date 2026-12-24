// Colors of numbers that run from below 0 to above it. A plot that colors marks by a column of numbers and sets no
// colors of its own gets red below 0, white at 0 and blue above when the values cross 0, as Queria's maps color them.
// The spec cannot say whether they do, so Queria reads the smallest and largest value before it draws.

type Spec = Record<string, unknown>;

const isObject = (v: unknown): v is Spec => typeof v === "object" && v !== null && !Array.isArray(v);

/** Keys with which a spec sets its own colors */
const OWN_COLORS = ["colorScale", "colorScheme", "colorRange", "colorInterpolate", "colorDomain", "colorPivot"];

/** A color written as a value (#94a3b8, red, none), which names no column. The query of a missing column would fail. */
export const isColor = (v: string): boolean =>
  /^(#|rgba?\(|hsla?\()/i.test(v) || /^(none|currentcolor|transparent)$/i.test(v) || (typeof CSS !== "undefined" && CSS.supports("color", v));

/** A column a mark colors by, and the data it reads */
export type ColorPart = { from: string; column: string };

/** The columns the marks of a plot color by, or none when the plot sets its own colors */
export const colorParts = (spec: Spec): ColorPart[] => {
  if (!Array.isArray(spec.plot) || OWN_COLORS.some((k) => k in spec)) return [];
  return spec.plot.flatMap((m) =>
    isObject(m) && typeof m.mark === "string" && isObject(m.data) && typeof m.data.from === "string"
      ? (["fill", "stroke"] as const).flatMap((k) =>
          typeof m[k] === "string" && !isColor(m[k]) ? [{ from: (m.data as Spec).from as string, column: m[k] as string }] : [],
        )
      : [],
  );
};

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** The SQL that reads the smallest and largest value of a part */
export const rangeSql = (part: ColorPart): string =>
  `SELECT min(${quote(part.column)}) AS lo, max(${quote(part.column)}) AS hi FROM ${quote(part.from)}`;

const isNumber = (v: unknown): v is number | bigint => typeof v === "number" || typeof v === "bigint";

/** Whether numbers from these ranges fall both below and above 0 */
export const crossesZero = (ranges: readonly { lo?: unknown; hi?: unknown }[]): boolean => {
  const numbers = ranges.filter((r) => isNumber(r.lo) && isNumber(r.hi));
  return numbers.some((r) => Number(r.lo) < 0) && numbers.some((r) => Number(r.hi) > 0);
};

/**
 * Whether a column holds colors (#3b82f6, rgb(…)) rather than values to color by. Read from its smallest and largest
 * value: when both start with the same "#" or "rgb(", every value between them does too.
 */
export const holdsColors = ({ lo, hi }: { lo?: unknown; hi?: unknown }): boolean => {
  const start = (v: unknown) => (typeof v === "string" ? /^(#|rgba?\(|hsla?\()/.exec(v)?.[0] : undefined);
  return start(lo) !== undefined && start(lo) === start(hi);
};

/**
 * The spec with the colors its marks are colored by when their columns hold colors, drawn as written and without a
 * legend, or else a diverging color scale around 0 when the numbers its marks are colored by cross 0, at any depth of
 * hconcat and vconcat. `range` reads the smallest and largest value of a part; a part it cannot read is left out.
 */
export const signedColors = async (spec: Spec, range: (part: ColorPart) => Promise<{ lo?: unknown; hi?: unknown }>): Promise<Spec> => {
  for (const key of ["hconcat", "vconcat"] as const)
    if (Array.isArray(spec[key]))
      return { ...spec, [key]: await Promise.all((spec[key] as unknown[]).map((s) => (isObject(s) ? signedColors(s, range) : s))) };
  const parts = colorParts(spec);
  if (parts.length === 0) return spec;
  const ranges = await Promise.all(parts.map((p) => range(p).catch(() => ({ lo: null, hi: null }))));
  if (ranges.every(holdsColors)) return { ...spec, colorScale: "identity" };
  return crossesZero(ranges) ? { ...spec, colorScale: "diverging", colorPivot: 0 } : spec;
};

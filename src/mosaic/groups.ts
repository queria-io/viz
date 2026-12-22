// Colors of groups. A plot that colors its marks by a column of names and sets no colors of its own gets Queria's
// colors; names that start with a number, such as age groups (0〜14歳, 15〜64歳), are steps of one thing and get light to
// dark blue. The spec does not say which names there are, so Queria reads them before it draws.
import { mix } from "../mosaic-map/palette.js";
import { GROUPS, ROLES, type Tone } from "../render/look.js";
import { type ColorPart, colorParts, isColor } from "./signs.js";

type Spec = Record<string, unknown>;

const isObject = (v: unknown): v is Spec => typeof v === "object" && v !== null && !Array.isArray(v);
const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** The SQL that reads the names of a part */
export const groupsSql = (part: ColorPart): string => `SELECT ${quote(part.column)} AS v FROM ${quote(part.from)} GROUP BY 1 ORDER BY 1 LIMIT 20`;

/** The colors for the names, or none when they are not names, or are more than there are colors. */
export const groupColors = (names: readonly unknown[], tone: Tone): string[] | undefined => {
  const known = names.filter((v) => v !== null && v !== undefined);
  if (known.length === 0 || !known.every((v) => typeof v === "string")) return undefined;
  const { soft, main, strong } = ROLES[tone];
  const steps = known.length > 1 && known.length <= 7 && known.every((v) => /^\s*[0-9０-９]/.test(v));
  if (steps) return known.map((_, i) => mix([soft, main, strong], i / (known.length - 1)));
  return known.length <= GROUPS[tone].length ? [...GROUPS[tone]] : undefined;
};

/** A plot of bars colored by a column: the axis they measure along, and the columns of the group and the amount */
const barsOf = (spec: Spec): { axis: "x" | "y"; from: string; group: string; amount: string } | undefined => {
  if (!Array.isArray(spec.plot)) return undefined;
  const bars = spec.plot.filter((m): m is Spec => isObject(m) && (m.mark === "barX" || m.mark === "barY"));
  const [bar] = bars;
  if (bars.length !== 1 || !isObject(bar.data) || typeof bar.data.from !== "string") return undefined;
  const axis = bar.mark === "barX" ? "x" : "y";
  const amount = bar[axis];
  return typeof amount === "string" && typeof bar.fill === "string" && !isColor(bar.fill) && !(`${axis}TickFormat` in spec)
    ? { axis, from: bar.data.from, group: bar.fill, amount }
    : undefined;
};

/**
 * The spec with amounts written without a sign when one group is drawn below 0 and the other above it, as the two
 * halves of a population pyramid are: the side says which group it is, and there are no negative people.
 */
export const mirroredAmounts = async (spec: Spec, locale: string | undefined, rows: (from: string, sql: string) => Promise<Spec[]>): Promise<Spec> => {
  for (const key of ["hconcat", "vconcat"] as const)
    if (Array.isArray(spec[key]))
      return { ...spec, [key]: await Promise.all((spec[key] as unknown[]).map((s) => (isObject(s) ? mirroredAmounts(s, locale, rows) : s))) };
  const bars = barsOf(spec);
  if (!bars) return spec;
  const { axis, from, group, amount } = bars;
  const sides = await rows(from, `SELECT min(${quote(amount)}) AS lo, max(${quote(amount)}) AS hi FROM ${quote(from)} GROUP BY ${quote(group)}`).catch(() => []);
  const below = sides.filter((s) => Number(s.lo) < 0 && Number(s.hi) <= 0).length;
  const above = sides.filter((s) => Number(s.hi) > 0 && Number(s.lo) >= 0).length;
  if (sides.length !== 2 || below !== 1 || above !== 1) return spec;
  return { ...spec, [`${axis}TickFormat`]: locale?.startsWith("ja") ? "abs-ja-compact" : "abs-compact" };
};

/** The spec with the colors of its groups, at any depth of hconcat and vconcat. `names` reads the names of a part. */
export const groupedColors = async (spec: Spec, tone: Tone, names: (part: ColorPart) => Promise<unknown[]>): Promise<Spec> => {
  for (const key of ["hconcat", "vconcat"] as const)
    if (Array.isArray(spec[key]))
      return { ...spec, [key]: await Promise.all((spec[key] as unknown[]).map((s) => (isObject(s) ? groupedColors(s, tone, names) : s))) };
  const parts = colorParts(spec);
  if (parts.length === 0) return spec;
  const read = await Promise.all(parts.map(names)).catch(() => undefined);
  const colors = read && groupColors([...new Set(read.flat())].sort(), tone);
  return colors ? { ...spec, colorRange: colors } : spec;
};

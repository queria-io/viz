import type { CircleLayerSpecification, ExpressionSpecification, FilterSpecification, LayerSpecification, Map as MapLibreMap, PointLike, StyleSpecification } from "maplibre-gl";
import { fetchFrom } from "../http.js";
import type { Tone } from "./tone.js";
import { mapTooltip } from "./tooltip.js";

/** Rows as objects */
export type Rows = readonly Record<string, unknown>[];
import { DIVERGING, LAYER_COLORS, type MapColors, mapColors, mix, OTHER, type Palette, PALETTES, RAMP, SERIES } from "./palette.js";

export type AreaLevel = "prefecture" | "city" | "small_area";

/**
 * How rows are put on the map: by area code (the shapes come from Queria's boundary tiles), by longitude and latitude,
 * or by a column of GeoJSON geometries (as text or objects, such as the output of ST_AsGeoJSON).
 * The values are column names. `color` colors by a column, `label` names a row on hover or tap.
 */
export type MapLayer = ({ area: AreaLevel; code: string } | { latitude: string; longitude: string } | { geometry: string }) & {
  color?: string;
  label?: string;
  opacity?: number;
  /** The layer's name, shown as the legend's title instead of the column name, and on hover. */
  name?: string;
  /** Show what the colors mean. On by default when `color` is set. */
  legend?: boolean;
  /**
   * How `color` is colored: one color per value, numbers on a linear or log scale, or numbers with a sign from red
   * (below zero) to blue (above). By default numbers (also numbers written as text) run red to blue when some are
   * below zero and some above and no `palette` is set, and otherwise on a scale that suits their spread; other
   * values get one color each. `threshold` cuts numbers at the values of `colorDomain`, with one color for each part.
   */
  scale?: "category" | "linear" | "log" | "diverging" | "threshold";
  /** Words for the low and high ends of the legend, such as ["減少", "増加"]. */
  ends?: readonly [string, string];
  /** The ramp for numbers, also for numbers with a sign. A layer without `color` takes its dark end. By default light to dark blue. */
  palette?: Palette;
  /** More columns shown on hover, one line each. */
  popup?: string[];
  /**
   * The values the colors are spread over: categories in the order of their colors, or numbers whose spread sets the
   * scale. By default the rows' own. Fixing it keeps the color of a value while the rows are filtered.
   */
  domain?: readonly unknown[];
  /**
   * What the author's colors stand for: the categories in the order of their colors, the two ends of the numbers (or
   * the low end, the middle and the high end), or the cuts of a `threshold` scale. Numbers beyond an end take its
   * color. Unlike `domain`, which stands for the rows, it is taken as written.
   */
  colorDomain?: readonly unknown[];
  /** The colors, as #rrggbb: one per category or part, or the stops of the ramp from few to many. A layer without `color` takes the last. */
  colorRange?: readonly string[];
  /** The color of rows without a value, as #rrggbb. When it is set, the legend shows it too. */
  colorUnknown?: string;
};

/** Queria's map styles (maps.queria.io). They keep their URL when the tiles are rebuilt, and hold the boundary sources. */
export const MAP_STYLES = {
  light: "https://maps.queria.io/v1/styles/light.json",
  dark: "https://maps.queria.io/v1/styles/dark.json",
} as const;

/** The base maps: `minimal` has land, water, borders and place names, to put data on; `standard` is a street map; `photo` is aerial photos. */
export const BASEMAPS = ["minimal", "standard", "photo"] as const;
export type Basemap = (typeof BASEMAPS)[number];

/** The style of a base map in a tone, with layers of maps.queria.io on it and the API key its loads count against. Without a key, only a base map without layers can be had. */
export const mapStyleUrl = (tone: Tone, key?: string, { basemap = "standard", layers = [] }: { basemap?: Basemap; layers?: readonly string[] } = {}): string => {
  const style = { minimal: `minimal-${tone}`, standard: tone, photo: "minimal-photo" }[basemap];
  const query = new URLSearchParams({ ...(layers.length > 0 && { layers: layers.join(",") }), ...(key && { key }) }).toString();
  return `https://maps.queria.io/v1/styles/${style}.json${query && `?${query}`}`;
};

/** Fetch a style of maps.queria.io. When its layers cannot be had (a wrong name, no key), says why and gives the base map alone. */
export const loadStyle = async (url: (layers?: readonly string[]) => string, layers: readonly string[] = [], onError?: (error: unknown) => void): Promise<StyleSpecification> => {
  const get = async (names: readonly string[]) => {
    const response = await fetchFrom(url(names));
    if (response.ok) return (await response.json()) as StyleSpecification;
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(`Could not load the ${names.length > 0 ? `map layers ${names.join(", ")}` : "base map"}: ${body?.error?.message ?? response.status}`);
  };
  if (layers.length === 0) return get([]);
  return get(layers).catch((error: unknown) => {
    onError?.(error);
    return get([]);
  });
};

/** The empty layer of Queria's styles that marks the place for data, under every label */
const DATA_SLOT = "queria-data";

/** The style's source for each area level. Another style needs these sources to draw areas. */
export const boundarySource = (area: AreaLevel): string => `queria-${area}`;

/**
 * Put a code into the form of the boundary tiles: restore leading zeros lost in numeric columns, and drop
 * the check digit of a 6-digit local government code.
 */
export const areaCode = (area: AreaLevel, value: unknown): string | null => {
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return null;
  const text = String(value).trim();
  if (text === "") return null;
  if (area === "small_area") return text.length === 8 || text.length === 10 ? `0${text}` : text;
  const digits = area === "prefecture" ? 2 : 5;
  return text.length >= digits ? text.slice(0, digits) : text.padStart(digits, "0");
};

/** A CSS gradient along the stops from `from` to `to` (0 to 1), with the colors in between. */
const gradient = (stops: readonly string[], from = 0, to = 1): string =>
  `linear-gradient(to right,${Array.from({ length: 7 }, (_, k) => mix(stops, from + ((to - from) * k) / 6)).join(",")})`;

/**
 * What the colors mean: a range of numbers along the `colors` stops, or one color per value. `mid` is the value at
 * the middle of the ramp: on a log scale, or zero when numbers with a sign run red to blue. `clamped` says that
 * values beyond `min` or `max` take the color of that end. `ends` are words for the two ends. Values beyond the
 * series colors are gathered as the last item, in gray.
 */
export type Legend = (
  | {
      column: string;
      min: number;
      max: number;
      mid?: number;
      colors: readonly string[];
      clamped?: { min: boolean; max: boolean };
      ends?: readonly [string, string];
    }
  | { column: string; items: { label: string; color: string }[] }
) & {
  /** The rows without a value, when the layer gives them a color */
  unknown?: { label: string; color: string };
};

/** A number, also from text or a bigint, or null. */
const toNumber = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "bigint" || (typeof v === "string" && v.trim() !== "") ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};

/** A value as text: dates without a time as the date only, objects as JSON. */
export const textOf = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) {
    const iso = v.toISOString();
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
  }
  if (typeof v === "object") return JSON.stringify(v, (_, x: unknown) => (typeof x === "bigint" ? x.toString() : x));
  return String(v);
};

/** Whether values are categories: more of them are not numbers than are. A few "-" in a number column stay numbers. */
const isCategorical = (values: unknown[]): boolean => {
  let [text, numeric] = [0, 0];
  for (const v of values) {
    if (toNumber(v) !== null) numeric++;
    else if (v !== null && v !== undefined && textOf(v).trim() !== "") text++;
  }
  return text > numeric;
};

/**
 * Whether to color positive numbers on a log scale: when the largest is at least ten times the smallest and the
 * median falls in the lightest fifth of a linear ramp, so that half of the rows would look the same.
 */
const isSkewed = (sorted: number[]): boolean => {
  const [min, max, median] = [sorted[0], sorted[sorted.length - 1], sorted[sorted.length >> 1]];
  return min > 0 && max >= min * 10 && (median - min) / (max - min) < 0.2;
};

const isJa = (locale: string | undefined): boolean => locale?.toLowerCase().startsWith("ja") ?? false;

/** The name of the gathered categories. */
const otherLabel = (locale: string | undefined): string => (isJa(locale) ? "その他" : "Other");

/** The parts of the numbers cut at `cuts`, in words. A cut belongs to the part above it. */
const partLabels = (cuts: readonly number[], locale: string | undefined): string[] => {
  const words = cuts.map((n) => formatNumber(n, locale));
  const [below, from] = isJa(locale) ? [(w: string) => `${w} 未満`, (w: string) => `${w} 以上`] : [(w: string) => `< ${w}`, (w: string) => `≥ ${w}`];
  return [below(words[0]), ...words.slice(1).map((w, i) => `${words[i]}${isJa(locale) ? "〜" : " – "}${w}`), from(words[words.length - 1])];
};

/** The value at the share q (0 to 1) of the sorted numbers. */
const quantile = (sorted: number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

/**
 * Numbers with a sign, red to white to blue around zero. Both sides run to the same bound, so that equal colors mean
 * equal sizes; the bound leaves out the outer 2% on each side, so that a few outliers do not wash out the rest.
 */
const divergingScale = (column: string, nums: (number | null)[], sorted: number[], ends: ColorOptions["ends"], stops: readonly string[]) => {
  const [min, max] = [sorted[0], sorted[sorted.length - 1]];
  const bound = Math.max(Math.abs(Math.min(0, quantile(sorted, 0.02))), Math.max(0, quantile(sorted, 0.98))) || Math.max(-min, max, 1);
  const t = (v: number) => Math.min(1, Math.max(0, 0.5 + v / (2 * bound)));
  return {
    colors: nums.map((v) => (v === null ? NO_VALUE : mix(stops, t(v)))),
    // Line widths follow the size, whichever the sign.
    positions: nums.map((v) => (v === null ? 0 : Math.min(1, Math.abs(v) / bound))),
    legend: {
      column,
      min: -bound,
      max: bound,
      mid: 0,
      colors: stops,
      clamped: { min: min < -bound, max: max > bound },
      ...(ends && { ends }),
    },
  };
};

export type ColorOptions = {
  scale?: MapLayer["scale"];
  /** Words for the low and high ends of the legend. */
  ends?: MapLayer["ends"];
  /** The stops of the number ramp. */
  ramp?: readonly string[];
  /** The author picked the ramp: numbers with a sign stay on it, unless the scale asks for red to blue. */
  ownRamp?: boolean;
  /** The colors of categories, in order. */
  series?: readonly string[];
  /** The color of every row without a color column. */
  fixed?: string;
  /** The language of the "Other" category. */
  locale?: string;
  /** Categories in the order of their colors, or numbers whose spread sets the scale, instead of the rows' own. */
  domain?: readonly unknown[];
  colorDomain?: MapLayer["colorDomain"];
  colorRange?: MapLayer["colorRange"];
  colorUnknown?: MapLayer["colorUnknown"];
};

type Scaled = { colors: string[]; positions: number[] | null; legend: Legend | null };

/** The color of a number that is missing, when the layer gives none */
const NO_VALUE = "#d4d4d4";

/** Whether a cell has no value: empty, or not a number on a scale of numbers */
const isEmpty = (v: unknown, numeric: boolean): boolean => (numeric ? toNumber(v) === null : textOf(v) === "");

/**
 * A color for each row, its position along the ramp (0 to 1, for line widths), and the legend. Numbers with a sign
 * run red to blue around zero; other numbers run from light to dark between the smallest and largest value, on a
 * log scale when a few values are far larger than the rest; categories take the series colors in order of first appearance, and the values after the seventh are
 * gathered in gray. Only the rows that are `placed` on the map count, so a total row without a shape does not
 * stretch the range.
 */
export const colorScale = (rows: Rows, column: string | undefined, placed: (i: number) => boolean = () => true, options: ColorOptions = {}): Scaled => {
  const scaled = scaleOf(rows, column, placed, options);
  const { colorUnknown, locale } = options;
  if (column === undefined || colorUnknown === undefined) return scaled;
  const numeric = scaled.positions !== null;
  const empty = rows.map((r) => isEmpty(r[column], numeric));
  const shown = empty.some((e, i) => e && placed(i));
  return {
    ...scaled,
    colors: scaled.colors.map((c, i) => (empty[i] ? colorUnknown : c)),
    legend: scaled.legend && shown ? { ...scaled.legend, unknown: { label: isJa(locale) ? "値なし" : "No data", color: colorUnknown } } : scaled.legend,
  };
};

const scaleOf = (
  rows: Rows,
  column: string | undefined,
  placed: (i: number) => boolean,
  { scale, ramp = RAMP, ownRamp = false, series: seriesColors = SERIES, fixed = LAYER_COLORS[0], locale, ends, domain, colorDomain, colorRange }: ColorOptions,
): Scaled => {
  if (column === undefined) return { colors: rows.map(() => fixed), positions: null, legend: null };
  const values = rows.map((r) => r[column]);
  const shown = values.filter((_, i) => placed(i));
  if (scale === "category" || (scale === undefined && isCategorical([...(colorDomain ?? shown)]))) {
    const other = otherLabel(locale);
    const series = colorRange ?? seriesColors;
    const order = [...new Set([...(colorDomain ?? domain ?? []), ...shown].map(textOf).filter((l) => l !== ""))];
    // With a domain the author wrote, the values it leaves out are gathered too.
    const most = colorDomain ? Math.min(series.length, new Set(colorDomain.map(textOf)).size) : series.length;
    const overflow = order.length > most;
    // When the values are gathered, a value that is itself "Other" joins them, so the legend has one "Other".
    const named = (overflow && !colorDomain ? order.filter((l) => l !== other) : order).slice(0, most);
    const colorOf = new Map(named.map((label, i) => [label, series[i]]));
    const rest = colorOf.get(other);
    return {
      colors: values.map((v) => colorOf.get(textOf(v)) ?? (textOf(v) === "" ? undefined : rest) ?? OTHER),
      positions: null,
      legend: { column, items: [...named.map((label) => ({ label, color: colorOf.get(label) ?? OTHER })), ...(overflow && rest === undefined ? [{ label: other, color: OTHER }] : [])] },
    };
  }
  const nums = values.map(toNumber);
  const stops = colorRange?.length === 1 ? [colorRange[0], colorRange[0]] : colorRange;
  const written = colorDomain?.map(toNumber).filter((v): v is number => v !== null).sort((a, b) => a - b) ?? [];
  if (scale === "threshold") {
    if (written.length === 0) throw new Error('A "threshold" scale needs numbers in "colorDomain"');
    const partOf = (v: number) => written.filter((cut) => v >= cut).length;
    const parts = colorRange ?? written.map((_, i) => mix(ramp, i / written.length)).concat(ramp[ramp.length - 1]);
    const colorOf = (i: number) => parts[Math.min(i, parts.length - 1)];
    return {
      colors: nums.map((v) => (v === null ? NO_VALUE : colorOf(partOf(v)))),
      positions: nums.map((v) => (v === null ? 0 : partOf(v) / written.length)),
      legend: { column, items: partLabels(written, locale).map((label, i) => ({ label, color: colorOf(i) })) },
    };
  }
  // A domain of numbers stands for the rows the scale was first made from, so the scale stays as it was.
  const fixedValues = domain?.map(toNumber).filter((v): v is number => v !== null) ?? [];
  const own = nums.filter((v, i): v is number => v !== null && placed(i));
  const sorted = written.length > 1 ? written : (fixedValues.length > 0 && own.length > 0 ? fixedValues : own).sort((a, b) => a - b);
  if (sorted.length === 0) return { colors: rows.map(() => fixed), positions: null, legend: null };
  const [min, max] = [sorted[0], sorted[sorted.length - 1]];
  // One value tells nothing apart: the rows take the layer's color, without a ramp in the legend.
  if (min === max) return { colors: rows.map(() => fixed), positions: null, legend: null };
  // A ramp the author picked (a palette) keeps numbers with a sign on that ramp, unless the scale asks for red to blue.
  if (scale === "diverging" || (scale === undefined && !ownRamp && !stops && min < 0 && max > 0)) return divergingScale(column, nums, sorted, ends, stops ?? DIVERGING);
  const log = scale === "log" ? min > 0 : scale === undefined && written.length === 0 && isSkewed(sorted);
  const at = log ? Math.log : (v: number) => v;
  const share = (v: number, from: number, to: number) => Math.min(1, Math.max(0, (at(v) - at(from)) / (at(to) - at(from))));
  // The middle the author wrote is at the middle of the ramp.
  const middle = written.length === 3 && written[1] > min && written[1] < max ? written[1] : undefined;
  const t = (v: number) => (middle === undefined ? share(v, min, max) : (share(v, min, middle) + share(v, middle, max)) / 2);
  const mid = middle ?? (log ? Math.sqrt(min * max) : undefined);
  const clamped = { min: own.some((v) => v < min), max: own.some((v) => v > max) };
  const positions = nums.map((v) => (v === null ? 0 : t(v)));
  return {
    colors: nums.map((v) => (v === null ? NO_VALUE : mix(stops ?? ramp, t(v)))),
    positions,
    legend: { column, min, max, colors: stops ?? ramp, ...(mid !== undefined && { mid }), ...(written.length > 1 && { clamped }), ...(ends && { ends }) },
  };
};

const div = (style: string, text = ""): HTMLDivElement => Object.assign(document.createElement("div"), { textContent: text, style: style });

export const formatNumber = (n: number, locale: string | undefined, digits?: number): string =>
  n.toLocaleString(locale, digits === undefined ? undefined : { maximumSignificantDigits: digits });

/** How a layer looks in the legend: its rows drawn as areas, lines or points. */
export type LayerKind = "fill" | "line" | "point";

/** What a layer added to a map shows in the legend. `color` is the layer's color when it has no color column. */
export type LegendEntry = {
  name?: string;
  kind: LayerKind;
  color: string;
  legend: Legend | null;
  /** The layer asked for no legend (`legend: false`). legendElement leaves it out. */
  hidden?: boolean;
};

/** The legend of a layer of maps.queria.io, as its styles hold it */
type StyleLegend = { title: Words; mark: "fill" | "line" | "circle"; items: { label: Words; color: string }[] };
type Words = { ja: string; en: string };

/** What the legend shows for the layers that a style of maps.queria.io was asked for */
export const styleLegends = (metadata: unknown, locale: string | undefined): AddedMapLayer[] => {
  const legends = (metadata as { "queria:legends"?: StyleLegend[] } | undefined)?.["queria:legends"] ?? [];
  const word = (w: Words) => (locale?.toLowerCase().startsWith("ja") ? w.ja : w.en);
  return legends.map(({ title, mark, items }, i) => ({
    id: `queria-legend-${i}`,
    name: word(title),
    kind: mark === "circle" ? "point" : mark,
    color: items[0].color,
    legend: items.length > 1 ? { column: word(title), items: items.map(({ label, color }) => ({ label: word(label), color })) } : null,
    error: null,
  }));
};

const swatch = (kind: LayerKind, color: string): HTMLDivElement =>
  div(`flex:none;width:10px;height:${kind === "line" ? 3 : 10}px;border-radius:${kind === "point" ? "50%" : "2px"};background:${color}`);

/** The entries a legend shows: a layer without a color column only when several layers are drawn */
export const legendShown = (list: readonly LegendEntry[]): LegendEntry[] => list.filter((e) => !e.hidden && (e.legend !== null || (list.length > 1 && e.name)));

export type LegendOptions = {
  /** The language of the numbers. By default the browser's. */
  locale?: string;
  /** The corner of the map the legend is drawn in. Top left by default. */
  corner?: "top-left" | "bottom-left";
};

/**
 * The legend drawn over a corner of the map: one section per layer, titled with the layer's name or else the
 * column. A layer without a color column shows its color when several layers are drawn. Labels come from the data,
 * so they are set as text. Returns null when there is nothing to show.
 */
export const legendElement = (
  entries: LegendEntry | LegendEntry[],
  theme: "light" | "dark",
  { locale, corner = "top-left" }: LegendOptions = {},
): HTMLElement | null => {
  const shown = legendShown(Array.isArray(entries) ? entries : [entries]);
  if (shown.length === 0) return null;
  const box = div(
    `position:absolute;${corner === "top-left" ? "top" : "bottom"}:8px;left:8px;z-index:2;max-width:45%;max-height:calc(100% - 48px);box-sizing:border-box;overflow-y:auto;padding:6px 8px;border-radius:4px;font:12px/1.4 sans-serif;display:flex;flex-direction:column;gap:4px;${theme === "dark" ? "background:rgba(23,23,23,.85);color:#e5e5e5" : "background:rgba(255,255,255,.9);color:#262626"}`,
  );
  box.className = "queria-legend";
  shown.forEach(({ name, kind, color, legend }) => {
    const section = div("");
    if (legend === null) {
      const item = div("display:flex;align-items:center;gap:4px;font-weight:600");
      item.append(swatch(kind, color), name ?? "");
      box.append(item);
      return;
    }
    section.append(div("font-weight:600;margin-bottom:2px", name ?? legend.column));
    if ("min" in legend) {
      // On a log scale the middle value shows that colors are not proportional to the values.
      const labels = [legend.min, ...(legend.mid === undefined ? [] : [legend.mid]), legend.max];
      // A clamped end shows that values beyond it take its color.
      const prefix = (i: number) => (i === 0 && legend.clamped?.min ? "≤" : i === labels.length - 1 && legend.clamped?.max ? "≥" : "");
      const row = div("display:flex;justify-content:space-between;gap:8px");
      row.append(...labels.map((n, i) => div("", prefix(i) + formatNumber(n, locale, i === 1 && labels.length === 3 && n !== 0 ? 2 : undefined))));
      section.append(div(`width:120px;height:8px;border-radius:2px;background:${gradient(legend.colors)}`), row);
      if (legend.ends) {
        const words = div("display:flex;justify-content:space-between;gap:8px;font-weight:600");
        // Red and blue words on the red to blue legend; on a light to dark ramp the light end is too pale for text.
        const wordColor = (i: number) => (legend.colors === DIVERGING ? `color:${DIVERGING[i === 0 ? 0 : DIVERGING.length - 1]}` : "");
        words.append(...legend.ends.map((w, i) => div(wordColor(i), i === 0 ? `← ${w}` : `${w} →`)));
        section.append(words);
      }
    } else {
      legend.items.forEach(({ label, color: c }) => {
        const item = div("display:flex;align-items:center;gap:4px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis");
        item.append(swatch(kind, c), label);
        section.append(item);
      });
    }
    if (legend.unknown) {
      const item = div("display:flex;align-items:center;gap:4px;white-space:nowrap");
      item.append(swatch(kind, legend.unknown.color), legend.unknown.label);
      section.append(item);
    }
    box.append(section);
  });
  return box;
};

/** The value of a cell on hover, numbers in the locale. */
const cellText = (v: unknown, locale: string | undefined): string => {
  const n = typeof v === "number" || typeof v === "bigint" ? toNumber(v) : null;
  return n === null ? textOf(v) : formatNumber(n, locale);
};

/** "column: value", or null when the cell is empty, so that hover shows no line without a value. */
const cellLine = (row: Record<string, unknown>, column: string, locale: string | undefined, name = column): string | null =>
  row[column] === null || row[column] === undefined || row[column] === "" ? null : `${name}: ${cellText(row[column], locale)}`;

/** Lines shown on hover: the label, the colored value under the layer's name, then the popup columns. */
const hoverLines = (row: Record<string, unknown>, layer: MapLayer, locale: string | undefined): string[] => {
  const colored = layer.color === undefined || layer.color === layer.label ? null : cellLine(row, layer.color, locale, layer.name);
  return [
    colored === null ? (layer.name ?? null) : null,
    layer.label === undefined ? null : textOf(row[layer.label]),
    colored,
    ...(layer.popup ?? []).filter((c) => c !== layer.color && c !== layer.label).map((c) => cellLine(row, c, locale)),
  ].filter((l): l is string => !!l);
};

/** The row's [lng, lat], or null when either is missing, not a number, or out of range. */
const positionOf = (row: Record<string, unknown>, layer: { latitude: string; longitude: string }): [number, number] | null => {
  const [lng, lat] = [toNumber(row[layer.longitude]), toNumber(row[layer.latitude])];
  return lng === null || lat === null || Math.abs(lng) > 180 || Math.abs(lat) > 90 ? null : [lng, lat];
};

type Geometry = Exclude<GeoJSON.Geometry, GeoJSON.GeometryCollection>;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const isLine = (g: Geometry): boolean => g.type === "LineString" || g.type === "MultiLineString";
const isPoint = (g: Geometry): boolean => g.type === "Point" || g.type === "MultiPoint";

/**
 * The simple geometries in a value: a GeoJSON geometry as text or an object. Geometry collections are split; a
 * polygon collected with a line is the line's arrowhead (`head`), and is filled with the line's color.
 */
export const geometryParts = (value: unknown): { geometry: Geometry; head: boolean }[] => {
  const g = typeof value === "string" ? parseJson(value) : value;
  if (g === null || typeof g !== "object" || !("type" in g)) return [];
  if (g.type === "GeometryCollection" && "geometries" in g && Array.isArray(g.geometries)) {
    const parts = g.geometries.flatMap(geometryParts);
    const withLine = parts.some((p) => isLine(p.geometry));
    return parts.map((p) => ({ geometry: p.geometry, head: p.head || (withLine && !isLine(p.geometry) && !isPoint(p.geometry)) }));
  }
  return "coordinates" in g && Array.isArray(g.coordinates) ? [{ geometry: g as Geometry, head: false }] : [];
};

/** The simple geometries in a value. */

const parsedParts = new WeakMap<Record<string, unknown>, Map<string, ReturnType<typeof geometryParts>>>();

/**
 * The geometry parts of a row's column, parsed once per row: placing, coloring, drawing and fitting a layer all
 * read them, and the GeoJSON text of large shapes is slow to parse.
 */
const rowParts = (row: Record<string, unknown>, column: string): ReturnType<typeof geometryParts> => {
  let byColumn = parsedParts.get(row);
  if (!byColumn) parsedParts.set(row, (byColumn = new Map()));
  let parts = byColumn.get(column);
  if (!parts) byColumn.set(column, (parts = geometryParts(row[column])));
  return parts;
};

const rowGeometries = (row: Record<string, unknown>, column: string): Geometry[] => rowParts(row, column).map((p) => p.geometry);

/** Every [lng, lat] in nested coordinates. */
const positions = (c: unknown): [number, number][] =>
  Array.isArray(c) && typeof c[0] === "number" && typeof c[1] === "number" ? [[c[0], c[1]]] : Array.isArray(c) ? c.flatMap(positions) : [];

type Bbox = [number, number, number, number];

/** The key of a code in the bbox index. Small areas are indexed by their city. */
const bboxKey = (area: AreaLevel, code: string): string => (area === "small_area" ? code.slice(0, 5) : code);

/** Whether the boundary tiles have the code, judged by the bbox index. Without an index every code counts. */
const knownCode = (area: AreaLevel, code: string, index: Record<string, Bbox> | null): boolean =>
  index === null || ((area !== "small_area" || code.length === 9 || code.length === 11) && Object.hasOwn(index, bboxKey(area, code)));

/** Whether a row can be put on the map: it has a position, a geometry, or an area code the boundary tiles have. */
const isPlaced = (layer: MapLayer, row: Record<string, unknown>, index: Record<string, Bbox> | null): boolean => {
  if ("latitude" in layer) return positionOf(row, layer) !== null;
  if ("geometry" in layer) return rowParts(row, layer.geometry).length > 0;
  const code = areaCode(layer.area, row[layer.code]);
  return code !== null && knownCode(layer.area, code, index);
};

/** How the layer's rows are drawn: geometries with any line as lines, only points as points, others as areas. */
export const layerKind = (layer: MapLayer, rows: Rows): LayerKind => {
  if ("latitude" in layer) return "point";
  if ("area" in layer) return "fill";
  const all = rows.flatMap((r) => rowGeometries(r, layer.geometry));
  return all.some(isLine) ? "line" : all.length > 0 && all.every(isPoint) ? "point" : "fill";
};

/** Line widths in pixels: fixed, or from thin to thick along the ramp when the lines are colored by numbers. */
const LINE_WIDTH = { fixed: 3, min: 1, max: 5 };

/** Where the layer stands among the layers drawn together, for its color without a color column. */
type LayerContext = { index?: number; locale?: string; tone?: Tone; palette?: MapColors; bbox?: Record<string, Bbox> | null };

/** How a layer colors its rows. `ramp` is that of a layer that picks none, and `fixed` the color of a layer without a color column. */
export const colorOptions = (layer: MapLayer, palette: MapColors, ramp: readonly string[], index: number, locale: string | undefined): ColorOptions & { fixed: string } => {
  const { scale, ends, domain, colorDomain, colorRange, colorUnknown } = layer;
  const bad = [...(colorRange ?? []), ...(colorUnknown === undefined ? [] : [colorUnknown])].find((c) => !/^#[0-9a-f]{6}$/i.test(c));
  if (bad !== undefined) throw new Error(`Cannot read the color ${JSON.stringify(bad)}: write the colors of a map as #rrggbb`);
  return {
    scale, ends, domain, colorDomain, colorRange, colorUnknown, locale,
    ramp: layer.palette ? PALETTES[layer.palette] : ramp,
    ownRamp: layer.palette !== undefined,
    series: palette.series,
    fixed: colorRange?.at(-1) ?? (layer.palette ? PALETTES[layer.palette][1] : palette.layers[index % palette.layers.length]),
  };
};

/** The colors, ramp positions and legend of a layer's rows. */
const layerColors = (layer: MapLayer, rows: Rows, { index = 0, locale, tone, palette = mapColors(tone), bbox = null }: LayerContext) => {
  const options = colorOptions(layer, palette, layerKind(layer, rows) === "line" ? palette.lines : palette.ramp, index, locale);
  return { fixed: options.fixed, ...colorScale(rows, layer.color, (i) => isPlaced(layer, rows[i], bbox), options) };
};

/** Points as GeoJSON. Rows without a valid position are left out. A feature's `row` is the index of its row. */
export const pointFeatures = (rows: Rows, layer: MapLayer & { latitude: string; longitude: string }, context: LayerContext = {}): GeoJSON.FeatureCollection => {
  const { colors } = layerColors(layer, rows, context);
  return {
    type: "FeatureCollection",
    features: rows.flatMap((r, i) => {
      const position = positionOf(r, layer);
      if (position === null) return [];
      return [{ type: "Feature" as const, geometry: { type: "Point" as const, coordinates: position }, properties: { color: colors[i], hover: hoverLines(r, layer, context.locale).join("\n"), row: i } }];
    }),
  };
};

/**
 * Geometries as GeoJSON. Rows without a geometry are left out. A feature's `row` is the index of its row; lines
 * colored by numbers have a `width`, and arrowheads have `head`.
 */
export const geometryFeatures = (rows: Rows, layer: MapLayer & { geometry: string }, context: LayerContext = {}): GeoJSON.FeatureCollection => {
  const { colors, positions: at } = layerColors(layer, rows, context);
  return {
    type: "FeatureCollection",
    features: rows.flatMap((r, i) =>
      rowParts(r, layer.geometry).map(({ geometry, head }) => ({
        type: "Feature" as const,
        geometry,
        properties: {
          color: colors[i],
          hover: hoverLines(r, layer, context.locale).join("\n"),
          row: i,
          ...(at && { width: LINE_WIDTH.min + (LINE_WIDTH.max - LINE_WIDTH.min) * at[i] }),
          ...(head && { head: true }),
        },
      })),
    ),
  };
};

/**
 * Color and hover lines by area code. The first row of a code wins. Codes that the bbox `index` does not have
 * are left out, and do not count toward the color range.
 */
export const areaRows = (
  rows: Rows,
  layer: MapLayer & { area: AreaLevel; code: string },
  index: Record<string, Bbox> | null = null,
  context: LayerContext = {},
): Map<string, { color: string; hover: string }> => {
  const codes = rows.map((r) => areaCode(layer.area, r[layer.code]));
  const known = rows.map((r) => isPlaced(layer, r, index));
  const { colors } = layerColors(layer, rows, { ...context, bbox: index });
  const out = new Map<string, { color: string; hover: string }>();
  rows.forEach((r, i) => {
    const code = codes[i];
    if (code !== null && known[i] && !out.has(code)) out.set(code, { color: colors[i], hover: hoverLines(r, layer, context.locale).join("\n") });
  });
  return out;
};

const union = (boxes: Bbox[]): Bbox | null =>
  boxes.length === 0
    ? null
    : boxes.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);

const bboxIndexes = new Map<string, Promise<Record<string, Bbox>>>();

/** The bbox index at the URL, fetched once per page. */
const bboxIndex = (url: string): Promise<Record<string, Bbox>> => {
  const found = bboxIndexes.get(url);
  if (found) return found;
  const p = fetchFrom(url)
    .then((res) => {
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      return res.json() as Promise<Record<string, Bbox>>;
    })
    .catch((e: unknown) => {
      bboxIndexes.delete(url);
      throw e;
    });
  bboxIndexes.set(url, p);
  return p;
};

/** The bbox index of the style's boundary tiles, or null when the style has none or it fails to load. */
const styleBboxIndex = async (map: MapLibreMap): Promise<Record<string, Bbox> | null> => {
  const url = (map.getStyle().metadata as Record<string, unknown> | undefined)?.["queria:bbox"];
  return typeof url === "string" ? bboxIndex(url).catch(() => null) : null;
};

const pointBox = ([lng, lat]: [number, number]): Bbox => [lng, lat, lng, lat];

/**
 * The bounds of geometries, such as those of the rows or of the features queryRenderedFeatures returns. Small areas
 * have no bounds of their own in the bbox index, so the map first fits their city and then their drawn features.
 */
export const geometriesBounds = (geometries: { type: string; coordinates?: unknown }[]): Bbox | null =>
  union(geometries.flatMap((g) => positions(g.coordinates)).map(pointBox));

/** The bounds of the points or geometries, or of the areas from the bbox index (small areas use their city). */
export const boundsOf = (layer: MapLayer, rows: Rows, codes: string[], index: Record<string, Bbox> | null): Bbox | null => {
  if ("latitude" in layer) return union(rows.flatMap((r) => [positionOf(r, layer)].filter((p) => p !== null).map(pointBox)));
  if ("geometry" in layer) return geometriesBounds(rows.flatMap((r) => rowGeometries(r, layer.geometry)));
  if (index === null) return null;
  return union(codes.flatMap((c): Bbox[] => {
    const box = index[bboxKey(layer.area, c)];
    return box ? [box] : [];
  }));
};

/** maplibre-gl's stylesheet for a version, from the CDN that serves the package. */
export const maplibreCss = (version: string): string => `https://cdn.jsdelivr.net/npm/maplibre-gl@${version}/dist/maplibre-gl.css`;

/** Whether a stylesheet of the page already styles the map, such as maplibre-gl's CSS bundled into the app. */
const pageHasMapCss = (): boolean =>
  [...document.styleSheets].some((sheet) => {
    try {
      return [...sheet.cssRules].some((r) => r instanceof CSSStyleRule && r.selectorText.includes(".maplibregl-map"));
    } catch {
      // Rules of a stylesheet from another origin cannot be read.
      return false;
    }
  });

/** Link maplibre-gl's stylesheet once, unless the page has it already. Without it the map's controls and popups break. */
export const linkCss = (version: string): void => {
  if (document.querySelector('link[href*="maplibre-gl"]') || pageHasMapCss()) return;
  document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: maplibreCss(version) }));
};

type Maplibre = typeof import("maplibre-gl");

/**
 * maplibre-gl's exports. Version 6 is an ES module with named exports only; version 5 is UMD and has them
 * on the default export.
 */
export const loadMaplibre = async (): Promise<Maplibre> => {
  const m: Maplibre & { default?: Maplibre } = await import("maplibre-gl");
  return typeof m.Map === "function" ? m : (m.default ?? m);
};

/**
 * An id to give a layer of addMapLayers (`{ layer, rows, id: ROWS_LAYER }`), to listen to it for clicks:
 * `map.on("click", ROWS_LAYER, ...)`. Without an id, layers are named `${ROWS_LAYER}-<n>`.
 * Geometries add `<id>-line` and `<id>-point`. A feature's `code` property is its area code;
 * for points and geometries, its `row` property is the index of its row.
 */
export const ROWS_LAYER = "queria-rows";

/**
 * Rows to add to a map as one layer. `id` names its MapLibre layers, `queria-rows-<n>` by default. `index` picks the
 * color of a layer without a color column, by default its position in the list; pass the position among all the
 * layers so that hiding one does not change the colors of the others.
 */
export type MapLayerRows = { layer: MapLayer; rows: Rows; id?: string; index?: number };

/** A layer added by addMapLayers. `error` says why no row could be placed; such a layer is not drawn. */
export type AddedMapLayer = LegendEntry & { id: string; error: string | null };

export type AddMapLayersOptions = {
  /** Light or dark basemap: on a dark one, larger amounts are brighter. Light by default. */
  tone?: Tone;
  /** The colors of the layers, instead of the standard ones for the tone. */
  colors?: MapColors;
  /**
   * Add the layers under these layers of the map: areas under `fill`, lines and points under `point`. By default
   * areas go under the first label of the base map, so place names stay readable, and lines and points on top.
   */
  below?: { fill?: string; point?: string };
  /** The language of numbers on the legend and on hover. By default the page's `lang`. */
  locale?: string;
  /**
   * Show the rows' text in a popup on hover and tap. `false` shows none, for maps that open popups of their own:
   * get the text under the pointer with `textAt`.
   */
  popups?: boolean;
};

const ORDER: Record<LayerKind, number> = { fill: 0, line: 1, point: 2 };
const POLYGON: FilterSpecification = ["all", ["==", "$type", "Polygon"], ["!has", "head"]];
const HEAD: FilterSpecification = ["all", ["==", "$type", "Polygon"], ["has", "head"]];

/**
 * Add rows to a MapLibre map whose style has loaded, such as a map with layers of its own. Each entry becomes one
 * layer, colored by its values and shown on hover; areas go under lines and lines under points. Areas need the
 * boundary sources of Queria's style (`queria-<level>`). Returns what the legend shows for each layer, the bounds
 * of all the rows, and a function that removes the layers. The legend is not drawn: pass the layers to
 * legendElement.
 */
export const addMapLayers = async (
  map: MapLibreMap,
  entries: MapLayerRows[],
  { below = {}, tone, colors, locale = map.getContainer().closest("[lang]")?.getAttribute("lang") || undefined, popups = true }: AddMapLayersOptions = {},
): Promise<{ layers: AddedMapLayer[]; bounds: Bbox | null; remove: () => void; textAt: (point: PointLike) => string[] }> => {
  const maplibregl = await loadMaplibre();
  const index = entries.some((e) => "area" in e.layer) ? await styleBboxIndex(map) : null;
  const slot = map.getLayer(DATA_SLOT) ? DATA_SLOT : map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  const [fillBelow, pointBelow] = [below.fill ?? slot, below.point];
  const added: string[] = [];
  const sources: string[] = [];
  const hovers = new Map<string, (f: { properties: Record<string, unknown> }) => string | undefined>();
  const boxes: Bbox[] = [];
  const addLayer = (spec: LayerSpecification, before: string | undefined, hover?: (f: { properties: Record<string, unknown> }) => string | undefined) => {
    map.addLayer(spec, before && map.getLayer(before) ? before : undefined);
    added.push(spec.id);
    if (hover) hovers.set(spec.id, hover);
  };
  const byProperty = (f: { properties: Record<string, unknown> }) => f.properties.hover as string | undefined;
  const layers = entries.map(({ layer, rows, ...entry }, i): AddedMapLayer & { add: () => void } => {
    const id = entry.id ?? `${ROWS_LAYER}-${i}`;
    const context = { index: entry.index ?? i, locale, tone, palette: colors };
    const kind = layerKind(layer, rows);
    const { fixed, legend } = layerColors(layer, rows, { ...context, bbox: index });
    const base = { id, name: layer.name, kind, color: fixed, legend: layer.legend === false ? null : legend, ...(layer.legend === false && { hidden: true }) };
    const opacity = layer.opacity ?? (kind === "fill" ? 0.6 : 0.9);
    const fail = (error: string) => ({ ...base, error, add: () => {} });
    if ("area" in layer) {
      const source = boundarySource(layer.area);
      if (!map.getSource(source)) throw new Error(`The map style has no source "${source}". Use Queria's style to draw areas`);
      const areas = areaRows(rows, layer, index, context);
      const codes = [...areas.keys()];
      if (codes.length === 0) return rows.length > 0 ? fail(`No value of "${layer.code}" matched a ${layer.area} code`) : { ...base, error: null, add: () => {} };
      const box = boundsOf(layer, rows, codes, index);
      if (box) boxes.push(box);
      return {
        ...base,
        error: null,
        add: () =>
          addLayer(
            {
              id,
              type: "fill",
              source,
              "source-layer": layer.area,
              // A match on a literal list is a lookup table; "in" would scan the list for every feature.
              filter: ["match", ["get", "code"], codes, true, false],
              paint: {
                "fill-color": ["match", ["get", "code"], ...[...areas].flatMap(([c, a]) => [c, a.color]), "rgba(0,0,0,0)"] as unknown as string,
                "fill-opacity": opacity,
                "fill-outline-color": "#ffffff",
              },
            },
            fillBelow,
            (f) => areas.get(String(f.properties.code))?.hover,
          ),
      };
    }
    const data = "latitude" in layer ? pointFeatures(rows, layer, context) : geometryFeatures(rows, layer, context);
    if (rows.length > 0 && data.features.length === 0)
      return fail("latitude" in layer ? `No row has numbers in both "${layer.latitude}" and "${layer.longitude}"` : `No row has a GeoJSON geometry in the column "${layer.geometry}"`);
    const box = boundsOf(layer, rows, [], null);
    if (box) boxes.push(box);
    const point = (pointId: string): CircleLayerSpecification => ({
      id: pointId,
      type: "circle",
      source: id,
      filter: ["==", "$type", "Point"],
      paint: { "circle-radius": 4, "circle-color": ["get", "color"], "circle-opacity": opacity, "circle-stroke-width": 1, "circle-stroke-color": "#ffffff" },
    });
    const width: ExpressionSpecification = ["coalesce", ["get", "width"], LINE_WIDTH.fixed];
    const lines: FilterSpecification = ["==", "$type", "LineString"];
    const round = { "line-cap": "round", "line-join": "round" } as const;
    return {
      ...base,
      error: null,
      add: () => {
        map.addSource(id, { type: "geojson", data });
        sources.push(id);
        if ("latitude" in layer) {
          addLayer(point(id), pointBelow, byProperty);
          return;
        }
        addLayer({ id, type: "fill", source: id, filter: POLYGON, paint: { "fill-color": ["get", "color"], "fill-opacity": opacity, "fill-outline-color": "#ffffff" } }, fillBelow, byProperty);
        // A white casing lifts the lines off the base map.
        addLayer({ id: `${id}-casing`, type: "line", source: id, filter: lines, layout: round, paint: { "line-color": "#ffffff", "line-width": ["+", width, 2], "line-opacity": 0.8 } }, pointBelow);
        addLayer({ id: `${id}-line`, type: "line", source: id, filter: lines, layout: round, paint: { "line-color": ["get", "color"], "line-width": width, "line-opacity": opacity } }, pointBelow, byProperty);
        addLayer({ id: `${id}-head`, type: "fill", source: id, filter: HEAD, paint: { "fill-color": ["get", "color"] } }, pointBelow, byProperty);
        addLayer(point(`${id}-point`), pointBelow, byProperty);
      },
    };
  });
  // Areas first, then lines, then points, so that points stay on top.
  [...layers].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]).forEach((l) => l.add());

  const ids = [...hovers.keys()];
  // The text of the topmost feature of each layer under the point. A row drawn by several map layers (a line and
  // its arrowhead) gives the same text once.
  const textAt = (point: PointLike): string[] => {
    const shown = ids.filter((id) => map.getLayer(id));
    if (shown.length === 0) return [];
    const seen = new Set<string>();
    const texts = new Set<string>();
    for (const f of map.queryRenderedFeatures(point, { layers: shown })) {
      if (seen.has(f.layer.id)) continue;
      seen.add(f.layer.id);
      const text = hovers.get(f.layer.id)?.(f);
      if (text) texts.add(text);
    }
    return [...texts];
  };
  const forget = popups ? mapTooltip(map, maplibregl.Popup, tone).add(textAt) : undefined;
  return {
    layers: layers.map(({ add: _, ...l }) => l),
    bounds: union(boxes),
    textAt,
    remove: () => {
      forget?.();
      [...added].reverse().forEach((id) => map.getLayer(id) && map.removeLayer(id));
      sources.forEach((id) => map.getSource(id) && map.removeSource(id));
    },
  };
};

import { DIVERGING, mix } from "../mosaic-map/palette.js";
import { TONES, type Tone } from "../render/look.js";
import type { Theme } from "../render/themes.js";
import { isColor } from "./signs.js";

type Spec = Record<string, unknown>;

const isObject = (v: unknown): v is Spec => typeof v === "object" && v !== null && !Array.isArray(v);

/** Marks drawn with lines: their color is the stroke. */
const STROKED = new Set([
  "line", "lineX", "lineY", "ruleX", "ruleY", "tickX", "tickY", "link", "arrow", "vector", "vectorX", "vectorY", "spike",
  "regressionY", "contour", "delaunayLink", "delaunayMesh", "hull", "voronoiMesh", "densityX", "densityY",
]);
/** Marks that draw a line through the rows, drawn 2px wide unless the spec sets strokeWidth. */
export const LINES = new Set(["line", "lineX", "lineY", "regressionY"]);
/** Marks the look leaves as Plot draws them. */
const KEEP = /^(axis|grid|frame|graticule|sphere|image|geo$)/;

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

/** Apply mark colors without changing sort order, tooltips or data queries. */
export function paintMarks(
  plot: Spec, entries: unknown[], theme: Theme, tone: Tone,
  decorate?: (entry: Spec, index: number) => Spec,
): unknown[] {
  const { fg, base } = TONES[tone];
  const { main, quiet } = theme.roles;
  // Series have the main color, and gray next to marks colored by a column. A highlight grays what is not selected.
  const markBefore = (i: number): number => {
    for (let j = i - 1; j >= 0; j--) if (isObject(entries[j]) && typeof (entries[j] as Spec).mark === "string") return j;
    return -1;
  };
  const outside = (text: Spec) => tone === "dark" && !plot.style && entries.some((m) => {
    if (!isObject(m) || m.x !== text.x || m.y !== text.y) return false;
    return (m.mark === "barX" && Number(text.dx) > 0) || (m.mark === "barY" && Number(text.dy) < 0);
  });
  const highlighted = new Set(entries.flatMap((e, i) => (isObject(e) && e.select === "highlight" ? [markBefore(i)] : [])));
  const grouped = entries.some(colorsByColumn);
  return entries.map((entry, i) => {
    if (!isObject(entry)) return entry;
    const e = entry;
    if (typeof e.mark === "string") {
      // Plot's 1.5px lines read thin at a dashboard's size
      const mark = { ...(LINES.has(e.mark) && !("strokeWidth" in e) ? { strokeWidth: theme.lineWidth } : {}), ...(decorate ? decorate(e, i) : e) };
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
}

/** Whether a mark colors by a column, as `"fill": "medium"` does, and not with a color such as `"fill": "#7846be"`. */
export const colorsByColumn = (e: unknown): boolean =>
  isObject(e) && typeof e.mark === "string" && (["fill", "stroke"] as const).some((k) => typeof e[k] === "string" && !isColor(e[k]));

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
  return isObject(v) && !(v instanceof Date) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "data" ? x : withRoles(x, roles)])) : v;
};

export function paintDefaults(spec: Spec, theme: Theme, tone: Tone, font: string) {
  const grid = gridOf(spec);
  const ground = groundOf({ ...grid, ...spec }, theme);
  const style = { fontFamily: font, fontSize: "14px", color: TONES[tone].muted, background: "transparent" };
  return {
    defaults: { ...numberColors(spec, theme), ...grid },
    attributes: { ...ground.attributes, style: isObject(spec.style) ? { ...style, ...spec.style } : (spec.style ?? style) },
    marks: ground.marks,
  };
}

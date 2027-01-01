import { followHighlights } from "./mosaic/contrast.js";
import type { FocusPlot } from "./mosaic/focus.js";
import { addTooltip } from "./mosaic/tooltip.js";
import { queriaTable } from "./mosaic/table.js";
import { placePlotLegends } from "./mosaic/legend.js";
import { axisDefaults, colorLabel, orderOf, sortOf, tipAt, withLegend } from "./mosaic/presentation.js";
import type { SpecExtension, Plot } from "./mosaic/extensions.js";
import { fitMargins } from "./mosaic/fit.js";
import { labeledMark, labelRender } from "./mosaic/labels.js";
import { amountOf, labelFormat, measureOf, withFormats } from "./mosaic/numbers.js";
import { paintDefaults, paintMarks, withRoles } from "./mosaic/paint.js";
import { ROLES, type Tone } from "./render/look.js";
import { themeOf, type ThemeSetting } from "./render/themes.js";

/** Measure tick labels on each draw, including draws after a selection. */
export const autoMargins = (): SpecExtension => ({ kind: "margins", mount: fitMargins });

/** Resolve named formats and shorten large values on measured axes. */
export const numberFormats = (locale?: string): SpecExtension => ({
  kind: "numbers",
  locale,
  defaults: (attributes) => withFormats(attributes, locale),
  apply(plot, { locale }) {
    const axis = measureOf(plot);
    const key = axis && axis + "TickFormat";
    return {
      ...(key && !(key in plot) ? { [key]: amountOf(locale, 6) } : {}),
      ...withFormats(plot, locale),
      plot: plot.plot.map((entry) =>
        entry && typeof entry === "object" ? withFormats(entry as Record<string, unknown>, locale) : entry),
    };
  },
});

/** Label a single bar series or the ends of lines using the mark's existing data. */
export const labels = (): SpecExtension => ({
  kind: "labels",
  apply(plot, { roles = ROLES.light, locale, dynamicInk }) {
    const mark = labeledMark(plot, plot.plot);
    if (!mark) return plot;
    const measure = plot[mark.mark === "barX" ? "xTickFormat" : "yTickFormat"];
    const format = labelFormat(measure, mark.offset === "normalize", locale);
    // A selection can change bar colors after Plot draws the text.
    const outlineBars = !dynamicInk && mark.mark !== "lineY" && plot.plot.some(
      (entry) => entry && typeof entry === "object" && "select" in entry && entry.select === "highlight",
    );
    const render = labelRender(mark, { roles, format, outlineBars });
    return { ...plot, plot: plot.plot.map((entry) => entry === mark ? { ...mark, render } : entry) };
  },
});

/** Set colors, line weights, grid and typography without enabling Doc interactions. */
export function theme(setting?: ThemeSetting, { tone = "light", font = "system-ui, sans-serif" }: { tone?: Tone; font?: string } = {}): SpecExtension {
  const palette = themeOf(setting, tone);
  return {
    kind: "theme",
    tone,
    roles: palette.roles,
    apply(input) {
      const plot = withRoles(input, palette.roles) as Plot;
      const paint = paintDefaults(plot, palette, tone, font);
      const marks = paintMarks(plot, plot.plot, palette, tone);
      return { ...paint.defaults, ...plot, ...paint.attributes, plot: [...paint.marks, ...marks] };
    },
  };
}

/** Use the host's current width for a single plot without an explicit width. */
export const fitWidth = (): SpecExtension => ({ kind: "width" });

/** Suppress redundant column labels, reserve axis space and localize dates. */
export const axes = (locale?: string): SpecExtension => ({
  kind: "axes",
  apply: (plot, context) => ({ ...axisDefaults(plot, locale ?? context.locale, false), ...plot }),
});

/** Add and position color legends unless the plot supplies its own. */
export const legends = (): SpecExtension => ({
  kind: "legends",
  apply: (plot) => ({ ...colorLabel(plot), ...plot, plot: withLegend(plot, plot.plot) }),
  mount: placePlotLegends,
});

type Mark = Record<string, unknown>;
function mapMarks(plot: Plot, defaults: (mark: Mark, i: number) => Mark): Plot {
  return {
    ...plot,
    plot: plot.plot.map((entry, i) =>
      entry && typeof entry === "object" && "mark" in entry ? { ...entry, ...defaults(entry, i) } : entry),
  };
}

/** Connect lines in coordinate order and stack series in legend order. */
export const markOrder = (): SpecExtension => ({
  kind: "order",
  apply: (plot) => mapMarks(plot, (mark) => ({ ...sortOf(mark), ...orderOf(mark) })),
});

/** Use one hover tip per plot unless the spec explicitly configures tips. */
export const tooltips = (): SpecExtension => ({
  kind: "tips",
  mount(root) {
    const controller = new AbortController();
    for (const plot of plotsOf(root)) {
      const tooltip = addTooltip(plot.element, controller.signal);
      const original = plot.render;
      const render = async () => {
        await original.call(plot);
        tooltip.clear();
      };
      plot.render = render;
      controller.signal.addEventListener("abort", () => {
        if (plot.render === render) plot.render = original;
      }, { once: true });
    }
    return () => controller.abort();
  },
  apply(plot, { tone, locale }) {
    const tip = tipAt(plot.plot, plot, { tone, locale });
    return mapMarks(plot, (mark, i) => tip(i, mark));
  },
});

/** Format table cells using the host language and retain Mosaic sorting. */
export const table = (): SpecExtension => ({ kind: "table", create: queriaTable });

type RenderedPlot = FocusPlot & { render: () => Promise<void> };
function plotsOf(root: Element): RenderedPlot[] {
  const nodes = root.matches("div.plot") ? [root] : [...root.querySelectorAll("div.plot")];
  return nodes.flatMap((node) => {
    const plot = (node as Element & { value?: RenderedPlot }).value;
    return typeof plot?.render === "function" ? [plot] : [];
  });
}

/** Adjust text on dimmed bars when a Mosaic highlight selection changes. */
export const highlightLabels = (): SpecExtension => ({
  kind: "contrast",
  mount(root, { tone = "light" }) {
    const undo = plotsOf(root).map((plot) => followHighlights(plot, tone));
    return () => undo.forEach((reset) => reset());
  },
});

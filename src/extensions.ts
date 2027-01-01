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
  apply(plot) {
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
  apply(plot, { roles = ROLES.light, locale }) {
    const mark = labeledMark(plot, plot.plot);
    if (!mark) return plot;
    const measure = plot[mark.mark === "barX" ? "xTickFormat" : "yTickFormat"];
    const format = labelFormat(measure, mark.offset === "normalize", locale);
    // A selection can change bar colors after Plot draws the text.
    const outlineBars = mark.mark !== "lineY" && plot.plot.some(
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
    roles: palette.roles,
    apply(input) {
      const plot = withRoles(input, palette.roles) as Plot;
      const paint = paintDefaults(plot, palette, tone, font);
      const marks = paintMarks(plot, plot.plot, palette, tone);
      return { ...paint.defaults, ...plot, ...paint.attributes, plot: [...paint.marks, ...marks] };
    },
  };
}

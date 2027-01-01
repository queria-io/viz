// Images of a Mosaic spec in Queria's look, such as cards for social media. Plot draws SVG, so the image is the
// plot's SVG on a solid background, with the sources under it.
import type { Dataset } from "../connection.js";
import { TONES, type Tone } from "../render/look.js";
import { themeOf } from "../render/themes.js";
import { BACKGROUND, PADDING, sizeOf, svgPng, withFooter } from "../render/export.js";
import { renderSpec, type RenderDocOptions } from "./with-map.js";
import { esc } from "../render/escape.js";
import { inspectLabels, type LabelReport } from "./inspect.js";
import { plotImage } from "./plot-image.js";
import { mapSvg } from "../mosaic-map/image.js";

export type SpecImageOptions = Pick<RenderDocOptions, "connection" | "recorded" | "connector" | "locale" | "defaultTheme"> & {
  /** Width and height of the plot in CSS pixels, padding and sources line left out. 552 × 231 by default, which with them makes a 600 × 315 card. */
  width?: number;
  height?: number;
  theme?: Tone;
  font?: string;
  /** Datasets to name in a line under the plot, with the Queria logo */
  sources?: readonly Dataset[];
};

const SVG_NS = "http://www.w3.org/2000/svg";

async function withFigure<T>(
  spec: Record<string, unknown>,
  { width = 552, height = 231, theme = "light", font = "system-ui, sans-serif", ...options }: SpecImageOptions,
  read: (el: HTMLDivElement) => T | Promise<T>,
): Promise<T> {
  const el = document.createElement("div");
  el.style.cssText = `position:absolute;left:-10000px;top:0;width:${width}px;color:${TONES[theme].fg};font-family:${font}`;
  if (options.locale) el.lang = options.locale;
  document.body.append(el);
  const map = Array.isArray(spec.map);
  const sized = Array.isArray(spec.plot) ? { width, height, ...spec } : map ? { height, ...spec } : spec;
  const doc = await renderSpec(el, sized, { ...options, theme }).catch((e: unknown) => {
    el.remove();
    throw e;
  });
  try {
    await doc.settled();
    return await read(el);
  } finally {
    doc.finalize();
    el.remove();
  }
}

/** Render at the requested size and inspect SVG text. Requires a browser with layout. */
export function inspectSpec(spec: Record<string, unknown>, options: Omit<SpecImageOptions, "sources"> = {}): Promise<LabelReport> {
  return withFigure(spec, options, async (el) => {
    if (!el.querySelector("div.plot > svg")) throw new Error("The spec drew no plot");
    await el.ownerDocument.fonts?.ready;
    return inspectLabels(el);
  });
}

/**
 * Draw a spec with a plot as an SVG image. Its queries are answered from `recorded` when they have one, so a recorded
 * spec needs no DuckDB. A spec of a map is drawn as the map with its legend, in browsers only. In Node, set up a DOM
 * first (globalThis.document and window, such as jsdom's): Plot draws with it.
 */
export const specSvg = async (spec: Record<string, unknown>, { sources = [], ...options }: SpecImageOptions = {}): Promise<string> =>
  withFigure(spec, options, async (el) => {
    const { theme = "light", font = "system-ui, sans-serif" } = options;
    const background = themeOf(spec.theme ?? options.defaultTheme, theme).paper ?? BACKGROUND[theme];
    const mapEl = Array.isArray(spec.map) ? el.querySelector<HTMLElement>(".queria-map") : null;
    const drawn = mapEl ? await mapSvg(mapEl) : null;
    if (drawn !== null) {
      const [w, h] = sizeOf(drawn).map((n) => n + PADDING * 2);
      const svg = `<svg xmlns="${SVG_NS}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="${background}"/>${drawn.replace("<svg ", `<svg x="${PADDING}" y="${PADDING}" `)}</svg>`;
      return sources.length > 0 ? withFooter(svg, sources, theme, font, { locale: options.locale, background }) : svg;
    }
    const plot = plotImage(el);
    const w = plot.width + PADDING * 2;
    const h = plot.height + PADDING * 2;
    const svg = `<svg xmlns="${SVG_NS}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" color="${TONES[theme].fg}" font-family="${esc(font)}"><rect width="100%" height="100%" fill="${background}"/>${plot.draw(PADDING, PADDING)}</svg>`;
    return sources.length > 0 ? withFooter(svg, sources, theme, font, { locale: options.locale, background }) : svg;
  });

/** Draw a spec as a PNG image, as specSvg does, at `scale` times its size (2 by default). Browsers only. */
export const specPng = async (spec: Record<string, unknown>, { scale = 2, ...options }: SpecImageOptions & { scale?: number } = {}): Promise<Blob> =>
  svgPng(await specSvg(spec, options), scale);

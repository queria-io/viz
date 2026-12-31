// A map as an SVG image: the map's canvas (with deck.gl's points drawn into it) as a picture, and the legend and the
// map's attribution drawn as SVG over it, as they look on the page. Browsers only.
import type { Map as MapLibreMap } from "maplibre-gl";
import { formatNumber, legendShown, type LegendEntry } from "./layers.js";
import { mix } from "./palette.js";
import { mapOf } from "./map.js";
import type { Tone } from "./tone.js";

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Width of a line of text in pixels: full-width characters take a font size, others about 0.55 */
const textWidth = (text: string, size: number): number => [...text].reduce((n, c) => n + ((c.codePointAt(0) ?? 0) > 0x2e7f ? 1 : 0.55), 0) * size;

/** The map's canvas as a PNG data URL, once its tiles have loaded. Read in the frame it is drawn in, while it is there. */
const canvasImage = async (map: MapLibreMap): Promise<string> => {
  if (!map.loaded() || map.isMoving()) await new Promise((done) => map.once("idle", done));
  return new Promise((done) => {
    map.once("render", () => done(map.getCanvas().toDataURL("image/png")));
    map.triggerRepaint();
  });
};

const SIZE = 12;
const LINE = 17;
const GAP = 4;

const swatch = (kind: LegendEntry["kind"], color: string, x: number, y: number): string =>
  kind === "point"
    ? `<circle cx="${x + 5}" cy="${y + LINE / 2}" r="5" fill="${color}"/>`
    : `<rect x="${x}" y="${y + LINE / 2 - (kind === "line" ? 1.5 : 5)}" width="10" height="${kind === "line" ? 3 : 10}" rx="2" fill="${color}"/>`;

const text = (x: number, y: number, s: string, { bold = false, anchor = "start", color }: { bold?: boolean; anchor?: string; color?: string } = {}): string =>
  `<text x="${x}" y="${y + LINE / 2}" dominant-baseline="central" text-anchor="${anchor}"${bold ? ' font-weight="600"' : ""}${color ? ` fill="${color}"` : ""}>${esc(s)}</text>`;

/** The legend as SVG at the map's top left, as legendElement draws it on the page */
export const legendSvg = (entries: readonly LegendEntry[], tone: Tone, { locale, maxWidth }: { locale?: string; maxWidth: number }): string => {
  const shown = legendShown(entries);
  if (shown.length === 0) return "";
  const parts: string[] = [];
  const widths: number[] = [];
  const [x, top] = [16, 16];
  let y = top;
  shown.forEach(({ name, kind, color, legend }, n) => {
    if (n > 0) y += GAP;
    if (legend === null) {
      parts.push(swatch(kind, color, x, y), text(x + 14, y, name ?? "", { bold: true }));
      widths.push(14 + textWidth(name ?? "", SIZE));
      y += LINE;
      return;
    }
    const title = name ?? legend.column;
    parts.push(text(x, y, title, { bold: true }));
    widths.push(textWidth(title, SIZE));
    y += LINE;
    if ("min" in legend) {
      const id = `g${Math.random().toString(36).slice(2)}`;
      const stops = Array.from({ length: 7 }, (_, k) => `<stop offset="${k / 6}" stop-color="${mix(legend.colors, k / 6)}"/>`).join("");
      parts.push(`<linearGradient id="${id}">${stops}</linearGradient><rect x="${x}" y="${y + 2}" width="120" height="8" rx="2" fill="url(#${id})"/>`);
      y += 12;
      const labels = [legend.min, ...(legend.mid === undefined ? [] : [legend.mid]), legend.max];
      const prefix = (i: number) => (i === 0 && legend.clamped?.min ? "≤" : i === labels.length - 1 && legend.clamped?.max ? "≥" : "");
      labels.forEach((v, i) => {
        const at = labels.length === 1 ? 0 : i / (labels.length - 1);
        const s = prefix(i) + formatNumber(v, locale, i === 1 && labels.length === 3 && v !== 0 ? 2 : undefined);
        parts.push(text(x + 120 * at, y, s, { anchor: at === 0 ? "start" : at === 1 ? "end" : "middle" }));
      });
      widths.push(120);
      y += LINE;
      if (legend.ends) {
        parts.push(text(x, y, `← ${legend.ends[0]}`, { bold: true }), text(x + 120, y, `${legend.ends[1]} →`, { bold: true, anchor: "end" }));
        y += LINE;
      }
    }
    const items = [...("items" in legend ? legend.items : []), ...(legend.unknown ? [legend.unknown] : [])];
    items.forEach(({ label, color: c }) => {
      parts.push(swatch(kind, c, x, y), text(x + 14, y, label));
      widths.push(14 + textWidth(label, SIZE));
      y += LINE;
    });
  });
  const width = Math.min(Math.max(...widths) + 16, maxWidth);
  const box = tone === "dark" ? { fill: "rgba(23,23,23,.85)", color: "#e5e5e5" } : { fill: "rgba(255,255,255,.9)", color: "#262626" };
  return (
    `<g font-family="sans-serif" font-size="${SIZE}" fill="${box.color}">` +
    `<rect x="${x - 8}" y="${top - 6}" width="${width}" height="${y - top + 12}" rx="4" fill="${box.fill}"/>${parts.join("")}</g>`
  );
};

/**
 * A map element that queriaMap made, as an SVG image of its size: the map with its points, the legend, and the map's
 * attribution at the bottom right. Null when the element is not such a map.
 */
export const mapSvg = async (el: HTMLElement): Promise<string | null> => {
  const found = await mapOf(el);
  if (!found) return null;
  const { map, entries, tone, locale } = found;
  const [w, h] = [el.clientWidth, el.clientHeight];
  const image = await canvasImage(map);
  const attribution = el.querySelector(".maplibregl-ctrl-attrib-inner")?.textContent?.trim() ?? "";
  const size = 10;
  const credit = attribution
    ? `<rect x="${w - textWidth(attribution, size) - 12}" y="${h - 18}" width="${textWidth(attribution, size) + 12}" height="18" fill="rgba(255,255,255,.8)"/>` +
      `<text x="${w - 6}" y="${h - 9}" dominant-baseline="central" text-anchor="end" font-family="sans-serif" font-size="${size}" fill="#333">${esc(attribution)}</text>`
    : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<image href="${image}" width="${w}" height="${h}"/>${legendSvg(entries, tone, { locale, maxWidth: w * 0.45 })}${credit}</svg>`
  );
};

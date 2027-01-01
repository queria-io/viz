import type { Dataset } from "../connection.js";
import { TONES, type Tone } from "./look.js";
import { sourcesText } from "./attribution.js";
import { esc } from "./escape.js";
import { logo } from "./poweredBy.js";

export const BACKGROUND = { light: "#ffffff", dark: "#18181b" } as const;
export const PADDING = 24;
const FOOTER = 36;
const SIZE = 13;

// Width of a line in ems: full-width characters take 1, others about 0.6.
const ems = (text: string): number => [...text].reduce((n, c) => n + ((c.codePointAt(0) ?? 0) > 0x2e7f ? 1 : 0.6), 0);

// The same line as under the charts on the page, as plain text, in the page's language.
const sourcesLine = (datasets: readonly Dataset[], locale?: string): string =>
  `${locale?.startsWith("ja") ? "出典" : "Source"}: ${sourcesText(datasets, (_, text) => text)}`;

export const sizeOf = (svg: string): [number, number] => {
  const root = /<svg[^>]*>/.exec(svg)?.[0] ?? "";
  const n = (k: string): number => Number(new RegExp(`\\s${k}="([\\d.]+)"`).exec(root)?.[1] ?? 0);
  return [n("width"), n("height")];
};

/** The chart with a line of sources and the logo under it, on the background, by default the page's. `locale` sets the word before the sources. */
export const withFooter = (chart: string, datasets: readonly Dataset[], tone: Tone, font: string, { locale, background = BACKGROUND[tone] }: { locale?: string; background?: string } = {}): string => {
  const [w, h] = sizeOf(chart);
  const { fg, muted } = TONES[tone];
  const [logoW, logoH] = [Math.round((SIZE + 3) * 4.17), SIZE + 3];
  const text = sourcesLine(datasets, locale);
  const room = Math.max(w - PADDING * 3 - logoW, 0);
  // A long line is squeezed to fit rather than cut, so every source stays named.
  const fit = room > 0 && ems(text) * SIZE > room ? ` textLength="${room}" lengthAdjust="spacingAndGlyphs"` : "";
  const y = h + FOOTER / 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h + FOOTER}" viewBox="0 0 ${w} ${h + FOOTER}">` +
    `<rect width="100%" height="100%" fill="${background}"/>${chart}` +
    `<text x="${PADDING}" y="${y}" dominant-baseline="central" font-family="${esc(font)}" font-size="${SIZE}" fill="${muted}"${fit}>${esc(text)}</text>` +
    logo.replace("<svg ", `<svg x="${w - PADDING - logoW}" y="${y - logoH / 2}" width="${logoW}" height="${logoH}" color="${fg}" `) +
    "</svg>"
  );
};

/** An SVG image as a PNG blob, at `scale` times its size. Browsers only. */
export const svgPng = async (svg: string, scale = 2): Promise<Blob> => {
  const [w, h] = sizeOf(svg);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(w * scale), height: Math.round(h * scale) });
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("This browser cannot draw on a canvas");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The image could not be made into a PNG"))), "image/png"),
  );
};

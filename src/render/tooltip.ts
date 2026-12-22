// The tooltip of charts and maps: what is pointed at on the first line, then its values, the name on the left and the
// number on the right. One look for both, on light and dark pages.
import { ROLES, TONES, type Tone } from "./look.js";

/** The box around the lines */
export const tooltipCss = (tone: Tone): string =>
  `box-sizing:border-box;width:max-content;max-width:min(280px,90vw);padding:8px 12px;border-radius:8px;border:1px solid ${TONES[tone].border};` +
  `background:${tone === "dark" ? "#29292f" : ROLES[tone].card};color:${TONES[tone].fg};box-shadow:0 4px 16px rgb(0 0 0/${tone === "dark" ? ".5" : ".14"});font-size:13px;line-height:1.5;text-align:left;pointer-events:none`;

/** Units written after a name, as "人口（人）" or "Population (people)". They go after the number. */
const UNIT = /^(.+?)\s*[（(](人|世帯|件|円|万円|億円|%|％|ポイント|pt|km|m|㎡|people|households|yen|USD)[）)]$/i;

/** A name and its value, or a line of its own. */
export type TooltipLine = string | readonly [name: string, value: string];

/** Lines written as text, "name: value" as the two parts */
export const tooltipLines = (text: string): TooltipLine[] =>
  text.split("\n").map((line) => {
    const at = line.indexOf(": ");
    return at > 0 ? [line.slice(0, at), line.slice(at + 2)] : line;
  });

const withUnit = ([name, value]: readonly [string, string]): readonly [string, string] => {
  const [, bare, unit] = UNIT.exec(name) ?? [];
  if (!bare || !unit) return [name, value];
  return [bare, value.endsWith(unit) ? value : /[%％]/.test(unit) ? value + unit : `${value} ${unit}`];
};

/** The lines as an element. The text comes from the data, so it is set as text, never as HTML. */
export const tooltipBody = (lines: readonly TooltipLine[], tone: Tone): HTMLElement => {
  const cell = (css: string, text: string): HTMLElement => {
    const el = document.createElement("div");
    el.style.cssText = `overflow-wrap:anywhere;${css}`;
    el.textContent = text;
    return el;
  };
  const body = document.createElement("div");
  body.style.cssText = "display:grid;grid-template-columns:auto auto;column-gap:16px";
  body.append(
    ...lines.flatMap((line) => {
      if (typeof line === "string") return [cell("grid-column:1/-1;font-weight:600", line)];
      const [name, value] = withUnit(line);
      return [cell(`color:${TONES[tone].muted}`, name), cell("font-weight:600;text-align:right;font-variant-numeric:tabular-nums", value)];
    }),
  );
  return body;
};

type Rect = { left: number; top: number; width: number; height: number };
export type Side = "above" | "above-right" | "above-left" | "right" | "left" | "below" | "below-right" | "below-left";

const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));

/** About the area of a short number */
const NUMBER = 500;

/**
 * Where a tooltip covers the least of what is written around the point, inside `room`. Above the point when it is all the
 * same. It stays on the `last` side unless another one leaves a number more to read, so that it does not jump about while it
 * follows a pointer.
 */
export const placeTooltip = (at: { x: number; y: number }, { width, height }: { width: number; height: number }, room: Rect, written: readonly Rect[], { gap = 14, last }: { gap?: number; last?: Side } = {}): { side: Side; left: number; top: number } => {
  const right = room.left + room.width;
  const bottom = room.top + room.height;
  const centered = Math.max(room.left, Math.min(at.x - width / 2, right - width));
  const beside = Math.max(room.top, Math.min(at.y - height / 2, bottom - height));
  const places: { side: Side; left: number; top: number }[] = [
    { side: "above", left: centered, top: at.y - height - gap },
    { side: "above-right", left: at.x + gap, top: at.y - height - gap / 2 },
    { side: "above-left", left: at.x - width - gap, top: at.y - height - gap / 2 },
    { side: "right", left: at.x + gap, top: beside },
    { side: "left", left: at.x - width - gap, top: beside },
    { side: "below", left: centered, top: at.y + gap },
    { side: "below-right", left: at.x + gap, top: at.y + gap / 2 },
    { side: "below-left", left: at.x - width - gap, top: at.y + gap / 2 },
  ];
  const fits = places.filter((p) => p.left >= room.left && p.left + width <= right && p.top >= room.top && p.top + height <= bottom);
  const covered = (p: { left: number; top: number }): number => written.reduce((sum, w) => sum + overlap({ ...p, width, height }, w), 0);
  const [first, ...rest] = fits.map((p) => ({ p, area: covered(p) }));
  if (!first) return places[5];
  const best = rest.reduce((b, c) => (c.area < b.area ? c : b), first);
  const same = [first, ...rest].find((c) => c.p.side === last);
  return same && same.area <= best.area + NUMBER ? same.p : best.p;
};

/** Whether the latest press on the element was with a finger. A click itself does not say so in every browser. */
export const watchTouch = (el: HTMLElement): (() => boolean) => {
  let touch = false;
  el.addEventListener("pointerdown", (e) => (touch = e.pointerType === "touch"), true);
  return () => touch;
};

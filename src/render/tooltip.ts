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

/** Whether the latest press on the element was with a finger. A click itself does not say so in every browser. */
export const watchTouch = (el: HTMLElement): (() => boolean) => {
  let touch = false;
  el.addEventListener("pointerdown", (e) => (touch = e.pointerType === "touch"), true);
  return () => touch;
};

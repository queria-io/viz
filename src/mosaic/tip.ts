import type { LookOptions } from "./theme.js";
import { TONES, type Tone } from "../render/look.js";
import { linesOf, tooltipOf } from "./tooltip.js";

type Spec = Record<string, unknown>;
type Channel = { label?: string; source?: Channel | null };
type Values = Spec & { channels: Record<string, Channel> };
type Render = (index: unknown, scales: unknown, values: Values, dimensions: unknown, context: unknown) => SVGGElement;

// Plot puts the tip in the page and moves it to its row in a microtask. Then its lines go to the tooltip of the plot.
function toTooltip(group: SVGGElement, key: string, tone: Tone, svg: SVGSVGElement, dot: boolean) {
  const tooltip = tooltipOf(svg);
  if (!tooltip) return false;
  group.style.visibility = "hidden";
  if (!group.firstElementChild) {
    tooltip.show(key, null);
    return true;
  }
  queueMicrotask(() => {
    const tip = group.firstElementChild;
    const frame = svg.closest("div.plot")?.getBoundingClientRect();
    if (!(tip instanceof SVGGElement) || !frame) return;
    const at = tip.getScreenCTM?.();
    tooltip.show(key, { lines: linesOf(group), x: (at?.e ?? 0) - frame.left, y: (at?.f ?? 0) - frame.top, tone, dot });
  });
  return true;
}

let readers = 0;

// A single measure can be named above a bar chart with hidden axes, e.g. "人口 ｜ 推計・人".
// Do not borrow a caption from a comparison, a legend or another panel.
function measure(title: string | undefined, ja: boolean): string | undefined {
  if (title && /[（(][^()（）]+[）)]$/.test(title) && !/[｜|]/.test(title)) return title;
  const parts = title?.split(/\s*[｜|]\s*/);
  if (!parts || parts.length !== 2) return undefined;
  const unit = parts[1].split("・").at(-1)?.trim();
  if (!unit || !/^(人|世帯|件|円|万円|億円|%|％|ポイント|pt|km|m|㎡|people|households|yen|USD)$/i.test(unit)) return undefined;
  return ja ? `${parts[0]}（${unit}）` : `${parts[0]} (${unit})`;
}

function label(plot: Spec, mark: Spec, axis: string, ja: boolean, title?: string) {
  const name = plot[axis + "Label"];
  if (typeof name === "string" && name.trim()) return name;
  const field = mark[axis];
  if ((axis === "x" && mark.mark === "barX") || (axis === "y" && mark.mark === "barY")) {
    const metric = measure(title, ja);
    if (metric) return metric;
  }
  if (field === "yr" || field === "year") return ja ? "年" : "Year";
  return typeof field === "string" && !field.startsWith("$") ? field : undefined;
}

function fitTip(group: SVGGElement) {
  const svg = group.ownerSVGElement;
  if (!svg?.isConnected) return;
  const frame = svg.getBoundingClientRect();
  const box = group.getBoundingClientRect();
  const dx = Math.max(frame.left - box.left, 0) + Math.min(frame.right - box.right, 0);
  const dy = Math.max(frame.top - box.top, 0) + Math.min(frame.bottom - box.bottom, 0);
  if (!dx && !dy) return;
  const scale = group.getScreenCTM();
  if (scale?.a && scale.d) group.setAttribute("transform", `translate(${dx / scale.a},${dy / scale.d}) ${group.getAttribute("transform") ?? ""}`);
}

// Plot displays a title instead of its other channels. Keep a plain name column as
// the first row and let Plot format the actual data (including stacked bar lengths).
// Work on the tip's channels only. No changes to scales, mark queries or recorded data.
function reader(plot: Spec, mark: Spec, tone: Tone, heading: boolean, labels: Record<string, string | undefined>) {
  const id = readers++;
  return (index: { fi?: number }, scales: unknown, values: Values, dimensions: unknown, context: { ownerSVGElement: SVGSVGElement }, next: Render) => {
    const { title: name, ...rest } = values.channels;
    const channels: Record<string, Channel> = heading && name ? { heading: { ...name, label: "" }, ...rest } : { ...values.channels };
    for (const key of ["x", "x1", "x2", "y", "y1", "y2"]) {
      const channel = channels[key];
      const text = labels[key[0]];
      if (!channel || !text) continue;
      let source = channel;
      while (source.source) source = source.source;
      if (source.source === null) continue;
      const category = (key === "x" && mark.mark === "barY") || (key === "y" && mark.mark === "barX");
      const hide = category && !plot[key + "Label"] && text === mark[key];
      channels[key] = { ...source, label: hide ? "" : text };
    }
    const copy: Values = { ...values, channels };
    if (heading) delete copy.title;
    const group = next(index, scales, copy, dimensions, context);
    if (toTooltip(group, `${id}-${index.fi ?? 0}`, tone, context.ownerSVGElement, /^(line|dot|area)/.test(String(mark.mark)))) return group;
    // A custom background may already pair with a custom plot text color.
    if (!mark.tip || typeof mark.tip !== "object" || !("fill" in mark.tip)) group.style.color = TONES[tone].fg;
    // Plot measures and places the tip in a microtask. Neither side may fit
    // on a phone; keep the box inside the SVG after that measurement.
    if (group.firstElementChild) queueMicrotask(() => fitTip(group));
    return group;
  };
}

export function tipOptions(plot: Spec, mark: Spec, { tone = "light", locale, title }: LookOptions): Spec {
  const ja = locale?.startsWith("ja") ?? false;
  const own = mark.tip;
  const options = typeof own === "object" && own ? own : typeof own === "string" ? { pointer: own } : {};
  const heading = (own === undefined || own === true) && typeof mark.title === "string" && !mark.title.startsWith("$") && !mark.channels;
  const labels: Record<string, string | undefined> = {};
  const format: Spec = {};
  if (heading) format.heading = true;
  if (mark.mark === "barY") format.x = true;
  if (mark.mark === "barX") format.y = true;
  for (const axis of ["x", "y"]) {
    // Plot treats a series of four-digit integers as years even for counts.
    const name = label(plot, mark, axis, ja, title);
    labels[axis] = name;
    if (plot[axis + "TickFormat"] === "percent") format[axis] = ".2~%";
    else if (name && /[（(](人|世帯|件|円|people|households|yen|USD)[）)]$/i.test(name)) format[axis] = ",";
  }
  return {
    fill: tone === "dark" ? "#29292f" : "#ffffff",
    stroke: TONES[tone].base,
    fontSize: 13,
    textPadding: 10,
    lineHeight: 1.45,
    lineWidth: 28,
    ...(mark.mark === "barX" && { preferredAnchor: "top" }),
    render: reader(plot, mark, tone, heading, labels),
    ...(Object.keys(format).length && { format }),
    ...options,
  };
}

// Connects the views of a document that read the same data: a click on a bar or on a shape of a map filters the other
// views of that data by the column clicked. Data of different names are connected by the document, with a Selection of
// its own in `params`. A block with `link: false` neither filters nor is filtered.
import type { Doc, DocBlock } from "./doc.js";

type Spec = Record<string, unknown>;
type SpecBlock = DocBlock & { type: "spec" };

/** What a click on the bars of a plot sets: the column of their axis, in a Selection of the document */
export type PlotLink = { column: string; axis: "x" | "y"; as: string };

const isObject = (v: unknown): v is Spec => typeof v === "object" && v !== null && !Array.isArray(v);
const isSpec = (b: DocBlock): b is SpecBlock => b.type === "spec";
const listOf = (v: unknown): Spec[] => (Array.isArray(v) ? v.filter(isObject) : []);
const fromOf = (mark: Spec): string | undefined => (isObject(mark.data) && typeof mark.data.from === "string" ? mark.data.from : undefined);
const isColumn = (v: unknown): v is string => typeof v === "string" && !v.startsWith("$");
const only = <T>(values: readonly T[]): T | undefined => (new Set(values).size === 1 ? values[0] : undefined);

/** The axis of a bar that holds what the bars are of */
const AXES: Readonly<Record<string, "x" | "y">> = { barX: "y", barY: "x" };

type Source = { from: string; bars?: { column: string; axis: "x" | "y" } };

/** The data and the column a click in the view selects by, when its marks agree on them and it has no interactor */
const sourceOf = (spec: Spec): Source | undefined => {
  const entries = listOf(spec.plot ?? spec.map);
  if (entries.some((e) => "select" in e)) return undefined;
  if (Array.isArray(spec.plot)) {
    const bars = entries.filter((e) => String(e.mark) in AXES);
    const from = only(bars.map(fromOf));
    const axis = only(bars.map((b) => AXES[String(b.mark)]));
    const column = axis && only(bars.map((b) => b[axis]));
    return from && axis && isColumn(column) ? { from, bars: { column, axis } } : undefined;
  }
  // The label names a row of the map. An area is selected by its code.
  const [mark, ...others] = entries.filter((e) => fromOf(e) !== undefined);
  if (!mark || others.length > 0 || !["area", "geo"].includes(String(mark.mark))) return undefined;
  const from = fromOf(mark);
  return from && (mark.mark === "area" ? isColumn(mark.code) : isColumn(mark.label)) ? { from } : undefined;
};

/** The names of the data whose rows the view shows. Numbers in a sentence keep the rows the sentence is about. */
const readBy = (spec: Spec): string[] => [
  ...listOf(spec.plot ?? spec.map).flatMap((e) => fromOf(e) ?? []),
  ...(isFiltered(spec) ? [String(spec.from)] : []),
  ...listOf(spec.hconcat ?? spec.vconcat).flatMap(readBy),
];
const isFiltered = (spec: Spec): boolean => (spec.input === "kpi" || spec.input === "table") && typeof spec.from === "string";

/** The document with its views connected, and what the clicks on its plots set, by block */
export const linkDoc = (doc: Doc): { doc: Doc; links: ReadonlyMap<string, PlotLink> } => {
  const open = doc.blocks.filter(isSpec).filter((b) => b.link !== false);
  const sources = new Map(open.flatMap((b) => { const s = sourceOf(b.spec); return s ? [[b.id, s] as const] : []; }));
  const linked = new Set([...sources].flatMap(([id, { from }]) => (open.some((b) => b.id !== id && readBy(b.spec).includes(from)) ? [from] : [])));
  if (linked.size === 0) return { doc, links: new Map() };
  const nameOf = (from: string): string => `link_${from}`;
  const params: Record<string, unknown> = Object.fromEntries([...linked].map((from) => [nameOf(from), { select: "crossfilter" }]));
  // A view is filtered by its own Selection and by the clicks. Its own clicks leave it whole.
  const filterOf = (from: string, own: unknown, cross: boolean): string => {
    if (typeof own !== "string") return `$${nameOf(from)}`;
    const name = `${nameOf(from)}_${own.replace(/^\$/, "")}${cross ? "_own" : ""}`;
    params[name] = { select: cross ? "crossfilter" : "intersect", include: [own, `$${nameOf(from)}`] };
    return `$${name}`;
  };
  const connect = (spec: Spec, cross: boolean): Spec => {
    const mark = (e: unknown): unknown => {
      if (!isObject(e)) return e;
      const from = fromOf(e);
      return from && linked.has(from) && isObject(e.data) ? { ...e, data: { ...e.data, filterBy: filterOf(from, e.data.filterBy, cross) } } : e;
    };
    return {
      ...spec,
      ...Object.fromEntries((["plot", "map"] as const).flatMap((k) => (Array.isArray(spec[k]) ? [[k, spec[k].map(mark)]] : []))),
      ...Object.fromEntries((["hconcat", "vconcat"] as const).flatMap((k) => (Array.isArray(spec[k]) ? [[k, spec[k].map((s: unknown) => (isObject(s) ? connect(s, cross) : s))]] : []))),
      ...(isFiltered(spec) && linked.has(String(spec.from)) && { filterBy: filterOf(String(spec.from), spec.filterBy, cross) }),
    };
  };
  const withToggle = (spec: Spec, from: string): Spec => {
    if (!Array.isArray(spec.map)) return spec;
    const at = spec.map.findIndex((e) => isObject(e) && fromOf(e) === from);
    const mark: Spec = spec.map[at];
    const toggle = { select: "toggle", as: `$${nameOf(from)}`, ...(mark.mark === "geo" && { columns: [mark.label] }) };
    return { ...spec, map: spec.map.toSpliced(at + 1, 0, toggle) };
  };
  const blocks = doc.blocks.map((b): DocBlock => {
    if (!isSpec(b) || !open.includes(b)) return b;
    const source = sources.get(b.id);
    const own = source && linked.has(source.from) ? source : undefined;
    const spec = connect(b.spec, own !== undefined);
    return { ...b, spec: own ? withToggle(spec, own.from) : spec };
  });
  const links = [...sources].flatMap(([id, { from, bars }]) => (bars && linked.has(from) ? [[id, { ...bars, as: nameOf(from) }] as const] : []));
  return { doc: { ...doc, params: { ...doc.params, ...params }, blocks }, links: new Map(links) };
};

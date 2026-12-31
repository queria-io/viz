// When a click filters a view, the view keeps the whole it was filtered from, faint, behind the part. A copy of each mark
// reads the same data without the clicks, and shows only while a click filters the mark. Filters that are not clicks,
// such as the year of a slider, apply to both.
import { isSelection, type MosaicClient, type Param, type Selection } from "@uwdata/mosaic-core";
import type { DocBlock } from "./doc.js";
import type { PlotLink } from "./link.js";
import type { Through } from "./relations.js";

type Spec = Record<string, unknown>;

/** How strong the whole is drawn, next to the part */
const FAINT = 0.25;
/** Marks whose length or area shows a part of a whole. A line filtered to a part has a scale of its own. */
const BARS: ReadonlySet<string> = new Set(["barX", "barY", "rectX", "rectY"]);
const SHAPES: ReadonlySet<string> = new Set(["area", "geo"]);
const SUFFIX = "_whole";

const isObject = (v: unknown): v is Spec => typeof v === "object" && v !== null && !Array.isArray(v);
const objects = (v: unknown): Spec[] => (Array.isArray(v) ? v.filter(isObject) : []);
const nameOf = (ref: unknown): string | undefined => (typeof ref === "string" && ref.startsWith("$") ? ref.slice(1) : undefined);

const togglesOf = (spec: Spec): string[] =>
  [spec.plot, spec.map, spec.hconcat, spec.vconcat]
    .flatMap(objects)
    .flatMap((e) => (typeof e.select === "string" && e.select.startsWith("toggle") ? (nameOf(e.as) ?? []) : togglesOf(e)));

/** The Selections a Selection is made of, through the ones it includes */
const madeOf = (name: string, params: Spec, seen: readonly string[] = []): string[] => {
  const p = params[name];
  const include = isObject(p) ? [p.include].flat().flatMap((n) => nameOf(n) ?? []) : [];
  return seen.includes(name) || include.length === 0 ? [name] : [...new Set(include.flatMap((n) => madeOf(n, params, [...seen, name])))];
};

export type Wholes = {
  /** The document's params with the Selections of the wholes */
  params: Spec;
  /** The spec with the whole behind the marks that a click filters. The marks have their colors by then. */
  behind: (spec: Spec) => Spec;
};

export const wholesOf = (blocks: readonly DocBlock[], links: ReadonlyMap<string, PlotLink>, params: Spec = {}, through: readonly Through[] = []): Wholes => {
  const made = new Set([...blocks.flatMap((b) => (b.type === "spec" ? togglesOf(b.spec) : [])), ...[...links.values()].map((l) => l.as)]);
  // A click that filters another data by a relation is a click there too.
  const clicks = new Set([...made, ...through.filter((t) => madeOf(t.source, params).some((n) => made.has(n))).map((t) => t.name)]);
  // Selections a view names without declaring them count too.
  const names = new Set([...Object.keys(params), ...clicks]);
  const wholes: Spec = Object.fromEntries(
    [...names].flatMap((name) => {
      const parts = madeOf(name, params);
      const rest = parts.filter((n) => !clicks.has(n)).map((n) => `$${n}`);
      return rest.length === parts.length ? [] : [[name + SUFFIX, { select: "intersect", ...(rest.length > 0 && { include: rest }) }]];
    }),
  );
  const behindIn =
    (marks: ReadonlySet<string>, faint: (mark: Spec) => Spec) =>
    (mark: Spec): Spec[] => {
      const data = isObject(mark.data) ? mark.data : {};
      const name = `${nameOf(data.filterBy)}${SUFFIX}`;
      return marks.has(String(mark.mark)) && mark.offset !== "normalize" && name in wholes ? [{ ...mark, ...faint(mark), data: { ...data, filterBy: `$${name}` } }] : [];
    };
  // Only the bars themselves: the values on hover and the numbers written on them are those of the part.
  const bars = behindIn(BARS, (m) => ({ opacity: Number(m.opacity ?? 1) * FAINT, tip: false, title: undefined, channels: undefined, render: undefined }));
  const shapes = behindIn(SHAPES, (m) => ({ opacity: Number(m.opacity ?? 0.6) * FAINT, legend: false }));
  // First, so that they are drawn under the others and an interactor still follows its own mark.
  const put = (entries: unknown, copy: (mark: Spec) => Spec[]): unknown => (Array.isArray(entries) ? [...objects(entries).flatMap(copy).map(defined), ...entries] : entries);
  const behind = (spec: Spec): Spec =>
    defined({
      ...spec,
      plot: put(spec.plot, bars),
      // A map by then is the input that draws it.
      entries: put(spec.entries, shapes),
      hconcat: within(spec.hconcat, behind),
      vconcat: within(spec.vconcat, behind),
    });
  return { params: { ...params, ...wholes }, behind };
};

const defined = (spec: Spec): Spec => Object.fromEntries(Object.entries(spec).filter(([, v]) => v !== undefined));
const within = (specs: unknown, f: (spec: Spec) => Spec): unknown => (Array.isArray(specs) ? specs.map((s: unknown) => (isObject(s) ? f(s) : s)) : specs);

/** The Selection of the part, by the Selection of its whole */
const partOf = new WeakMap<object, Selection>();

/** Pair the Selections made for the document. */
export const pairWholes = (active: ReadonlyMap<string, Param<unknown> | Selection>): void =>
  active.forEach((whole, name) => {
    const part = name.endsWith(SUFFIX) ? active.get(name.slice(0, -SUFFIX.length)) : undefined;
    if (part && isSelection(part)) partOf.set(whole, part);
  });

type Client = Pick<MosaicClient, "filterBy">;
const conditions = (client: Client): string => String(client.filterBy?.predicate(client as MosaicClient) ?? "");

/** For the mark of a whole: the Selection of its part, and whether a click filters the part among `marks`. Null for others. */
export const wholeState = (mark: Client, marks: readonly Client[]): { part: Selection; filtered: boolean } | null => {
  const part = mark.filterBy && partOf.get(mark.filterBy);
  if (!part) return null;
  const front = marks.find((m) => m.filterBy === part);
  return { part, filtered: front !== undefined && conditions(front) !== conditions(mark) };
};

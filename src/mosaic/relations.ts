// Relations between the data of a document, written once: {"from": "prices", "to": "cities", "on": "city_code"} says that
// each row of prices belongs to the row of cities with the same code. A selection made on cities then filters prices.
// It goes from `to` to `from`, never back: a use of land clicked in prices says nothing about the people of a city. A
// value of the key itself does pass, as a city clicked in prices is a city: it filters all that belongs to that city.
import { isSelection, type Param, type Selection, type SelectionClause } from "@uwdata/mosaic-core";
import { asNode, column, type ExprNode, InOpNode, Query, rewrite, ScalarSubqueryNode, tuple } from "@uwdata/mosaic-sql";
import { includedBy } from "./include.js";

/** Rows of `from` belong to a row of `to`. `on` is the column both have, or the columns of `from` and theirs in `to`. */
export type Relation = { from: string; to: string; on: string | Readonly<Record<string, string>> };

/**
 * A Selection of the document as it filters another data: the clauses of `source`, made on `from`, put in terms of `to`.
 * `reads` are the data its SQL reads on the way.
 */
export type Through = { name: string; source: string; from: string; to: string; reads: readonly string[] };

type Pairs = readonly (readonly [string, string])[];
export type Edge = { from: string; to: string; pairs: Pairs };

/** The source of a clause that came through a relation. What was clicked is the clause it came from. */
export class Passed {
  reset(): void {}
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const pairsOf = (on: Relation["on"]): Pairs => (typeof on === "string" ? [[on, on]] : Object.entries(on));

/** The relations from a data up to one it belongs to, nearest first. */
const pathUp = (edges: readonly Edge[], from: string, to: string): Edge[] | undefined => {
  if (from === to) return [];
  for (const e of edges) {
    const rest = e.from === from ? pathUp(edges, e.to, to) : undefined;
    if (rest) return [e, ...rest];
  }
  return undefined;
};

/** The relations of a document, checked: a selection must have one way to go from one data to another. */
export const edgesOf = (relations: unknown, data: Readonly<Record<string, unknown>> = {}): readonly Edge[] => {
  if (relations === undefined) return [];
  if (!Array.isArray(relations)) throw new Error('"relations" must be a list');
  const edges = relations.map((r: unknown, i): Edge => {
    const at = `relations[${i}]`;
    if (!isObject(r) || typeof r.from !== "string" || typeof r.to !== "string") throw new Error(`${at} needs "from" and "to", the names of two data`);
    for (const name of [r.from, r.to]) if (!Object.hasOwn(data, name)) throw new Error(`${at}: there is no data named "${name}"`);
    const { on } = r;
    const named = typeof on === "string" ? on !== "" : isObject(on) && Object.keys(on).length > 0 && Object.values(on).every((c) => typeof c === "string" && c !== "");
    if (!named) throw new Error(`${at} needs "on", a column or the columns of "${r.from}" with theirs in "${r.to}"`);
    return { from: r.from, to: r.to, pairs: pairsOf(on as Relation["on"]) };
  });
  const names = [...new Set(edges.flatMap((e) => [e.from, e.to]))];
  // Every way up from a data. One that comes back to where it was is a loop.
  const ways = (name: string, seen: readonly string[]): string[] =>
    edges.filter((e) => e.from === name).flatMap((e) => {
      if (seen.includes(e.to)) throw new Error(`"relations" go around in a loop: ${[...seen, e.to].join(", ")}`);
      return [e.to, ...ways(e.to, [...seen, e.to])];
    });
  names.forEach((name) => {
    const ends = ways(name, [name]);
    const twice = ends.find((n, i) => ends.indexOf(n) !== i);
    if (twice) throw new Error(`"relations" go from "${name}" to "${twice}" in more than one way`);
  });
  return edges;
};

/** The columns of a data a selection names, as columns of the data above it, when they are part of its key */
const lift = (columns: readonly string[], { pairs }: Edge): string[] | undefined => {
  const up = columns.map((c) => pairs.find(([own]) => own === c)?.[1]);
  return up.length > 0 && up.every((c) => c !== undefined) ? (up as string[]) : undefined;
};

type Start = { at: string; columns: readonly string[] };
/** Where a selection by these columns can go down from: its own data, and those above it that the columns are a key of */
const startsOf = (edges: readonly Edge[], start: Start): Start[] => [
  start,
  ...edges.filter((e) => e.from === start.at).flatMap((e) => {
    const columns = lift(start.columns, e);
    return columns ? startsOf(edges, { at: e.to, columns }) : [];
  }),
];

/** How a selection by `columns` of `from` reaches `to`: the data it goes down from, and the relations on the way */
const routeOf = (edges: readonly Edge[], from: string, columns: readonly string[], to: string): { start: Start; down: Edge[] } | undefined => {
  for (const start of startsOf(edges, { at: from, columns })) {
    const up = pathUp(edges, to, start.at);
    if (up) return { start, down: up.toReversed() };
  }
  return undefined;
};

/** The columns of the data below that hold the same values as these, when they are its key */
const lower = (columns: readonly string[], pairs: Pairs): string[] | undefined => {
  const own = columns.map((c) => pairs.find(([, up]) => up === c)?.[0]);
  return own.length > 0 && own.every((c) => c !== undefined) ? (own as string[]) : undefined;
};

/**
 * A Selection made on `from` by `columns` as it filters `to`, or undefined when it does not reach it. Without columns,
 * they can be any, and only the relations down from `from` count.
 */
export const throughTo = (edges: readonly Edge[], { source, from, columns, to }: { source: string; from: string; columns?: readonly string[]; to: string }): Through | undefined => {
  const route = from === to ? undefined : routeOf(edges, from, columns ?? [], to);
  if (!route) return undefined;
  const { reads } = route.down.reduce<{ now?: readonly string[]; reads: string[] }>(
    ({ now, reads }, e) => {
      const own = now && lower(now, e.pairs);
      return own ? { now: own, reads } : { now: e.pairs.map(([c]) => c), reads: [...reads, e.to] };
    },
    { now: columns && route.start.columns, reads: [] },
  );
  return { name: `${source}_to_${to}`, source, from, to, reads };
};

const nameOf = (field: ExprNode): string => (field as ExprNode & { column?: string }).column ?? "";

/** A clause made on one data, as it filters another. Null when it does not reach it. */
export const clauseThrough = (edges: readonly Edge[], clause: SelectionClause, from: string, to: string): SelectionClause | null => {
  if (!clause.predicate) return null;
  const fields = clause.fields?.map((f) => asNode(f)) ?? [];
  const route = routeOf(edges, from, fields.map(nameOf), to);
  if (!route) return null;
  const renamed = (now: SelectionClause, columns: readonly string[]): SelectionClause => {
    const next = columns.map((c) => column(c));
    const map = new Map<ExprNode, ExprNode>(now.fields.map((f, i) => [f, next[i]]));
    return { ...now, fields: next, predicate: rewrite(now.predicate as ExprNode, map) as ExprNode };
  };
  const start = route.start.at === from ? { ...clause, fields } : renamed({ ...clause, fields }, route.start.columns);
  return route.down.reduce((now, { to: above, pairs }): SelectionClause => {
    // A value of the key is written with the column of the data itself: no need to read the one above.
    const own = lower(now.fields.map(nameOf), pairs);
    if (own) return renamed(now, own);
    // The same nodes in the fields and in the predicate, so that Mosaic can aggregate by them beforehand.
    const keys = pairs.map(([c]) => column(c));
    const rows = Query.from(above).select(pairs.map(([, up]) => up)).where(now.predicate as ExprNode);
    return { ...now, fields: keys, meta: { type: "point" }, predicate: new InOpNode(keys.length === 1 ? keys[0] : tuple(keys), new ScalarSubqueryNode(rows)) };
  }, start);
};

/** Keep the Selections that filter other data in step with the ones they come from. */
export const followThrough = (active: ReadonlyMap<string, Param<unknown> | Selection>, edges: readonly Edge[], through: readonly Through[], signal?: AbortSignal): void =>
  through.forEach(({ name, source, from, to }) => {
    const [inner, outer] = [active.get(source), active.get(name)];
    if (!inner || !outer || !isSelection(inner) || !isSelection(outer)) return;
    // A source of its own: Mosaic aggregates beforehand by the columns of a source, and here they are other columns.
    const sources = new WeakMap<object, SelectionClause["source"]>();
    const sourceOf = ({ source }: SelectionClause): SelectionClause["source"] => {
      const own = sources.get(source) ?? new Passed();
      sources.set(source, own);
      return own;
    };
    const none = (c: SelectionClause): SelectionClause => ({ ...c, source: sourceOf(c), value: null, predicate: null });
    const passed = (c: SelectionClause): SelectionClause | undefined => {
      const next = clauseThrough(edges, c, from, to);
      return next ? { ...next, source: sourceOf(c) } : undefined;
    };
    // A clause on an unrelated axis must not invalidate the target. Clear it
    // only if this same source previously contributed a predicate.
    const forwarded = new WeakSet<object>();
    const clear = (c: SelectionClause) => {
      if (forwarded.delete(c.source)) outer.update(none(c));
    };
    let held: readonly SelectionClause[] = [];
    const follow = (): void => {
      const now = [...inner.clauses];
      const gone = held.filter((c) => !now.some((n) => n.source === c.source));
      const fresh = now.filter((c) => !held.includes(c));
      held = now;
      gone.forEach(clear);
      fresh.forEach((c) => {
        const next = passed(c);
        if (!next) return clear(c);
        forwarded.add(c.source);
        outer.update(next);
      });
    };
    inner.addEventListener("value", follow);
    // What is about to be selected, such as a bar under the pointer, is aggregated beforehand.
    const activate = (c: unknown) => {
      const next = passed(c as unknown as SelectionClause);
      if (next) outer.activate(next);
    };
    inner.addEventListener("activate", activate);
    signal?.addEventListener("abort", () => {
      inner.removeEventListener("value", follow);
      inner.removeEventListener("activate", activate);
    }, { once: true });
    follow();
  });

type Params = Readonly<Record<string, unknown>>;
const objectsIn = (v: unknown): Record<string, unknown>[] => {
  if (Array.isArray(v)) return v.flatMap(objectsIn);
  if (!isObject(v)) return [];
  return [v, ...[v.hconcat, v.vconcat, v.plot, v.map].flatMap(objectsIn)];
};

/** The data the inputs and the interactors that set a Selection read. Undefined stands for one that reads none. */
export const originsOf = (name: string, specs: readonly unknown[]): Set<string | undefined> => {
  const sets = (v: Record<string, unknown>): boolean => v.as === `$${name}`;
  const fromOf = (v: unknown): string[] => (isObject(v) && isObject(v.data) && typeof v.data.from === "string" ? [v.data.from] : []);
  return new Set(
    specs.flatMap(objectsIn).flatMap((v): (string | undefined)[] => {
      const input = "input" in v && sets(v) ? [typeof v.from === "string" ? v.from : undefined] : [];
      const views = [v.plot, v.map].flatMap((entries) => {
        if (!Array.isArray(entries) || !entries.some((e) => isObject(e) && sets(e))) return [];
        const froms = [...new Set(entries.flatMap(fromOf))];
        return froms.length > 0 ? froms : [undefined];
      });
      return [...input, ...views];
    }),
  );
};

/**
 * The Selections the document declares, as they filter the data below the one they are made on: a menu of cities filters
 * prices by the relation, though prices has no column of the menu's. One made on several data is left as it is written.
 */
export const declaredThrough = (edges: readonly Edge[], specs: readonly unknown[], params: Params = {}): Through[] => {
  if (edges.length === 0) return [];
  const names = [...new Set(edges.flatMap((e) => [e.from, e.to]))];
  const madeOf = (name: string, seen: readonly string[] = []): string[] =>
    seen.includes(name) ? [] : [name, ...includedBy(params[name]).flatMap((n) => madeOf(n, [...seen, name]))];
  return Object.entries(params).flatMap(([source, p]) => {
    if (!isObject(p) || !("select" in p)) return [];
    const origins = new Set(madeOf(source).flatMap((n) => [...originsOf(n, specs)]));
    const [from] = origins;
    return origins.size === 1 && from !== undefined ? names.flatMap((to) => throughTo(edges, { source, from, to }) ?? []) : [];
  });
};

/** The spec with each view filtered by the Selections as they filter the data it reads */
export const withThrough = <T>(spec: T, through: readonly Through[]): T => {
  if (through.length === 0) return spec;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isObject(v)) return v;
    const t = through.find((t) => t.to === v.from && v.filterBy === `$${t.source}`);
    return { ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "data" && Array.isArray(x) ? x : walk(x)])), ...(t && { filterBy: `$${t.name}` }) };
  };
  return walk(spec) as T;
};

/** The Selections to declare for them: each resolves its clauses as its source does, and is filled from it */
export const throughParams = (through: readonly Through[], params: Params = {}): Record<string, unknown> =>
  Object.fromEntries(
    through.map(({ name, source }) => {
      const { include: _include, value: _value, clauses: _clauses, ...rest } = (params[source] ?? { select: "crossfilter" }) as Record<string, unknown>;
      return [name, rest];
    }),
  );

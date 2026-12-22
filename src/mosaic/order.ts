// The order of the categories on a band axis whose marks keep the order of their rows (`sort: {y: "data"}`).
// Plot takes the domain of a sorted axis from the one mark that sorts it, so the rows of the other marks are left out
// (a ranking drawn as a top, a middle and a bottom part shows only the top), and Mosaic's queries do not keep the
// order of the rows. Queria reads the values of those marks in the order of their rows and gives them as the domain.

type Spec = Record<string, unknown>;

const isObject = (v: unknown): v is Spec => typeof v === "object" && v !== null && !Array.isArray(v);

const CHANNELS = ["x", "y", "fx", "fy"] as const;
type Channel = (typeof CHANNELS)[number];

/** One mark's part of an ordered axis: the column it puts on the axis and the data it reads */
export type OrderPart = { from: string; column: string };

/** The axis on which a bar has a name, and the data it reads */
const bandOf = (m: Spec): Channel | undefined => (m.mark === "barX" ? "y" : m.mark === "barY" ? "x" : undefined);
const fromOf = (m: Spec): string => (isObject(m.data) && typeof m.data.from === "string" ? m.data.from : "");

/** Whether the rows of a query come in an order it asks for: ORDER BY outside of any parentheses */
export const ordersRows = (sql: string): boolean => {
  const bare = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*/g, "");
  const outer = (s: string): string => {
    const next = s.replace(/\([^()]*\)/g, " ");
    return next === s ? s : outer(next);
  };
  return /\border\s+by\b/i.test(outer(bare));
};

/** The axes of a plot whose marks keep the order of their rows, and where their values come from */
export const orderedAxes = (spec: Spec, isOrdered: (from: string) => boolean = () => false): Partial<Record<Channel, OrderPart[]>> => {
  if (!Array.isArray(spec.plot)) return {};
  const out: Partial<Record<Channel, OrderPart[]>> = {};
  for (const ch of CHANNELS) {
    if (`${ch}Domain` in spec) continue;
    const marks = spec.plot.filter((m): m is Spec => isObject(m) && typeof m.mark === "string");
    const sorting = marks.filter((m) => (isObject(m.sort) && m.sort[ch] === "data") || (bandOf(m) === ch && !("sort" in m) && isOrdered(fromOf(m))));
    if (sorting.length === 0) continue;
    // A sort that reverses or limits the order is left to Plot: the domain given in its place would undo it.
    if (sorting.some((m) => isObject(m.sort) && ("reverse" in m.sort || "limit" in m.sort))) continue;
    // The domain holds the values of every mark on the axis. Each has to name a column of a table, without filters:
    // otherwise the values are not known.
    const onAxis = marks.filter((m) => m[ch] !== undefined);
    const parts = onAxis.flatMap((m) =>
      isObject(m.data) && typeof m.data.from === "string" && m.data.filterBy === undefined && typeof m[ch] === "string"
        ? [{ from: m.data.from, column: m[ch] as string }]
        : [],
    );
    if (parts.length === onAxis.length) out[ch] = parts;
  }
  return out;
};

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** The SQL that reads one part's values in the order they first come in its rows, each once */
export const orderSql = (part: OrderPart): string =>
  `SELECT v FROM (SELECT ${quote(part.column)} AS v, row_number() OVER () AS i FROM ${quote(part.from)}) GROUP BY v ORDER BY min(i)`;

/** The values in the order they first come, missing ones left out. An empty name is a category Plot draws. */
export const orderedValues = (lists: readonly (readonly unknown[])[]): unknown[] => {
  const seen = new Set<unknown>();
  const out: unknown[] = [];
  for (const v of lists.flat()) {
    if (v === null || v === undefined || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
};

/** The plot with the axes' domains given and the marks' "data" sorts on them taken out */
export const withOrders = (spec: Spec, domains: Partial<Record<Channel, unknown[]>>): Spec => {
  const channels = Object.keys(domains) as Channel[];
  if (channels.length === 0 || !Array.isArray(spec.plot)) return spec;
  const plot = spec.plot.map((m) => {
    if (!isObject(m) || !isObject(m.sort)) return m;
    const sort = Object.fromEntries(Object.entries(m.sort).filter(([k, v]) => !(channels.includes(k as Channel) && v === "data")));
    const { sort: _, ...rest } = m;
    return Object.keys(sort).length > 0 ? { ...rest, sort } : rest;
  });
  return { ...spec, ...Object.fromEntries(channels.map((ch) => [`${ch}Domain`, domains[ch]])), plot };
};

/**
 * The spec with the domains of its ordered axes, at any depth of hconcat and vconcat. `values` reads the values of a
 * part in the order of its rows. Bars without a sort keep the order of data whose SQL orders its rows (`isOrdered`).
 */
export const orderAxes = async (spec: Spec, values: (part: OrderPart) => Promise<unknown[]>, isOrdered?: (from: string) => boolean): Promise<Spec> => {
  for (const key of ["hconcat", "vconcat"] as const)
    if (Array.isArray(spec[key]))
      return { ...spec, [key]: await Promise.all((spec[key] as unknown[]).map((s) => (isObject(s) ? orderAxes(s, values, isOrdered) : s))) };
  const axes = Object.entries(orderedAxes(spec, isOrdered)) as [Channel, OrderPart[]][];
  if (axes.length === 0) return spec;
  const domains = await Promise.all(axes.map(async ([ch, parts]) => [ch, orderedValues(await Promise.all(parts.map(values)))] as const));
  // Only names make a band of categories. A domain of numbers or dates would bend a continuous scale at each value.
  return withOrders(spec, Object.fromEntries(domains.filter(([, d]) => d.length > 0 && d.every((v) => typeof v === "string"))));
};

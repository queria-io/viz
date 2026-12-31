import type { Doc } from "./doc.js";
import { edgesOf } from "./relations.js";
import { readsName } from "./theme.js";
import { textValues } from "./value.js";

type Spec = Record<string, unknown>;
const record = (x: unknown): x is Spec => !!x && typeof x === "object" && !Array.isArray(x);
const identifier = (x: unknown): x is string => typeof x === "string" && /^[a-z_]\w*$/i.test(x);
const quote = (s: string) => '"' + s + '"';
const only = (x: Spec, keys: string[]) => Object.keys(x).every((k) => keys.includes(k));
const inline = (text?: string) => text && textValues(text).length > 0;

type Fact = {
  axes: Set<string>;
  terms: Map<string, string>;
};

// Additive state is shared by marks and KPIs. Never average partial averages.
function rollup(fact: Fact, metric: unknown, kpi: boolean): Spec | undefined {
  if (!record(metric) || Object.keys(metric).length !== 1) return;
  const [[op, field]] = Object.entries(metric);
  if (!["avg", "sum", "count", "min", "max"].includes(op)) return;
  if (!identifier(field) && !(op === "count" && field === null)) return;
  const partial = (fn: string) => {
    const expr = fn + "(" + (field === null ? "*" : quote(field)) + ")";
    const existing = fact.terms.get(expr);
    if (existing) return existing;
    const used = new Set([...fact.axes, ...fact.terms.values()].map((k) => k.toLowerCase()));
    let name = "viz_" + fn + "_" + (field ?? "rows");
    while (used.has(name.toLowerCase())) name += "_";
    fact.terms.set(expr, name);
    return name;
  };
  if (op === "avg") {
    const sum = quote(partial("sum")),
      count = quote(partial("count"));
    return { sql: `sum(${sum}) / nullif(sum(${count}), 0)` };
  }
  const column = partial(op);
  if (op !== "count") return { [op]: column };
  // An empty KPI has one row, unlike an empty grouped bar series.
  return kpi ? { sql: `CAST(coalesce(sum(${quote(column)}), 0) AS BIGINT)` } : { sum: column };
}

/**
 * Build grouped sources for static dashboards. Return the input unchanged if
 * a consumer might need detail rows. Do not change the user's document.
 */
export function preaggregateDoc(doc: Doc): Doc {
  const { data, blocks, params } = doc;
  if (!data || inline(doc.title) || inline(doc.description)) return doc;
  const names = Object.keys(data);
  if (!names.length || !names.every(identifier) || new Set(names.map((n) => n.toLowerCase())).size !== names.length)
    return doc;
  if (Object.values(data).some((d) => d.type !== "table" || !only(d, ["type", "query"]))) return doc;
  const edges = edgesOf(doc.relations, data);
  const facts = new Map<string, Fact>();
  for (const name of names) {
    // An intermediate table may be read by a semi-join on a non-key field.
    if (edges.some((e) => e.to === name) || names.some((n) => n !== name && readsName(data[n], name))) continue;
    const axes = new Set(edges.filter((e) => e.from === name).flatMap((e) => e.pairs.map(([k]) => k)));
    if (![...axes].every(identifier)) return doc;
    facts.set(name, { axes, terms: new Map() });
  }
  if (!facts.size) return doc;
  // Validate all views and collect every grouping axis before allocating aliases.
  const uses: { fact: Fact; target: Spec; channel: string }[] = [];
  const filters = new Set<unknown>();
  let driver: string | undefined;
  const next = [];
  for (const b of blocks) {
    if (inline(b.title) || inline(b.description)) return doc;
    if (b.type !== "spec") {
      if (b.type === "text" && inline(b.markdown)) return doc;
      next.push(b);
      continue;
    }
    const s = b.spec;
    if (s.input === "kpi") {
      if (
        !only(s, ["input", "from", "compact", "value", "unit", "label", "filterBy"]) ||
        !identifier(s.from) ||
        !Object.hasOwn(data, s.from)
      )
        return doc;
      if (s.filterBy !== undefined) filters.add(s.filterBy);
      const fact = facts.get(s.from);
      const target = { ...s };
      if (fact) uses.push({ fact, target, channel: "value" });
      next.push({ ...b, spec: target });
      continue;
    }
    if (!only(s, ["plot", "width", "height", "xScale", "yScale", "xLabel", "yLabel"]) || !Array.isArray(s.plot))
      return doc;
    const [bar, ...actions] = s.plot;
    if (
      !record(bar) ||
      !only(bar, ["mark", "x", "y", "data", "fill"]) ||
      !record(bar.data) ||
      !only(bar.data, ["from", "filterBy"]) ||
      !identifier(bar.data.from) ||
      !Object.hasOwn(data, bar.data.from) ||
      (bar.fill !== undefined && (typeof bar.fill !== "string" || !/^#[a-f\d]{6}$/i.test(bar.fill)))
    )
      return doc;
    const axis = bar.mark === "barY" ? "x" : bar.mark === "barX" ? "y" : undefined;
    if (!axis || !identifier(bar[axis])) return doc;
    if (bar.data.filterBy !== undefined) filters.add(bar.data.filterBy);
    if (actions.length) {
      const [toggle, highlight] = actions;
      if (
        driver ||
        names.length !== 1 ||
        actions.length !== 2 ||
        !record(toggle) ||
        !record(highlight) ||
        !only(toggle, ["select", "as"]) ||
        toggle.select !== "toggle" + axis.toUpperCase() ||
        typeof toggle.as !== "string" ||
        !/^\$\w+$/.test(toggle.as) ||
        !only(highlight, ["select", "by"]) ||
        highlight.select !== "highlight" ||
        highlight.by !== toggle.as
      )
        return doc;
      driver = toggle.as;
    }
    const fact = facts.get(bar.data.from);
    const target = { ...bar };
    const spec: Spec = { ...s, plot: [target, ...actions] };
    if (fact) {
      const channel = axis === "x" ? "y" : "x";
      const metric = bar[channel];
      if (!record(metric) || Object.keys(metric).length !== 1) return doc;
      // Preserve explicit labels (including null) and hide internal partial names.
      const label = channel + "Label";
      if (spec[label] === undefined) {
        const [[op, field]] = Object.entries(metric);
        if (field !== null && !identifier(field)) return doc;
        spec[label] = op + "(" + (field ?? "*") + ")";
      }
      fact.axes.add(bar[axis]);
      uses.push({ fact, target, channel });
    }
    next.push({ ...b, spec });
  }
  if (driver) {
    const selection = params?.[driver.slice(1)];
    if (
      !record(selection) ||
      !only(selection, ["select"]) ||
      selection.select !== "single" ||
      Object.keys(params ?? {}).length !== 1 ||
      [...filters].some((f) => f !== driver)
    )
      return doc;
  } else if (filters.size || Object.keys(params ?? {}).length) return doc;

  for (const { fact, target, channel } of uses) {
    const value = rollup(fact, target[channel], channel === "value");
    if (!value) return doc;
    target[channel] = value;
  }
  const grouped = { ...data };
  for (const [name, { axes, terms }] of facts) {
    if (!terms.size) continue;
    const source = data[name];
    if (source.type !== "table" || !/^\s*SELECT\s/i.test(source.query) || /;|--|\/\*/.test(source.query)) return doc;
    const keys = [...axes].map(quote);
    const select = [...keys, ...[...terms].map(([term, alias]) => term + " AS " + quote(alias))];
    const by = keys.length ? " GROUP BY " + keys.join(", ") : "";
    grouped[name] = {
      type: "table",
      query: "SELECT " + select.join(", ") + " FROM (" + source.query + ") AS viz_source" + by,
    };
  }
  return uses.length ? { ...doc, data: grouped, blocks: next } : doc;
}

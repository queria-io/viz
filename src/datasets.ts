import { loader, type TableRef, type TableDiagnostics } from "./queria/registers.js";
import { relations, type Relation } from "./interactions.js";
import { viewerConnection } from "./runtime.js";
import { renderSpec as draw, type RenderSpecOptions, type Spec } from "./spec.js";
import { autoMargins } from "./extensions.js";

export type { TableRef, TableDiagnostics };
export type { LabelDiagnostic } from "./queria/registers.js";
export type { RowFilter } from "./queria/read.js";
type WithTables<T> = T extends unknown ? Omit<T, "data"> & {
  data: Record<string, TableRef | NonNullable<Spec["data"]>[string]>;
} : never;
export type DatasetSpec = WithTables<Spec>;
export type DatasetOptions = Omit<RenderSpecOptions, "connector"> & { maxRows?: number };

type Row = Record<string, unknown>;
const object = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
type Loaded = Pick<Awaited<ReturnType<ReturnType<typeof loader>>>, "registers" | "commit">;

// Resolve direct field names (including nested aggregate operands) against the
// physical schema. Expressions with hidden dependencies can use data.select.
function references(spec: DatasetSpec) {
  const fields = new Map<string, Set<string>>();
  function collect(value: unknown, set: Set<string>) {
    if (typeof value === "string") set.add(value);
    else if (Array.isArray(value)) value.forEach(v => collect(v, set));
    else if (object(value)) Object.values(value).forEach(v => collect(v, set));
  }
  function visit(view: unknown) {
    if (!object(view)) return;
    const data = object(view.data) && "mark" in view ? view.data : view;
    const from = data.from;
    if (typeof from === "string") {
      const set = fields.get(from) ?? new Set<string>();
      fields.set(from, set);
      for (const [key, value] of Object.entries(view))
        if (!["mark", "data", "from", "filterBy"].includes(key)) collect(value, set);
    }
    for (const key of ["plot", "vconcat", "hconcat"])
      if (Array.isArray(view[key])) view[key].forEach(visit);
  }
  visit(spec);
  return fields;
}

// A shared register is a logical parent. The selection traverses key columns
// without joining the fact rows or replacing codes with display names.
function edges(tables: Map<string, Loaded>, aliases: Set<string>, fields: Map<string, Set<string>>) {
  const parents = new Map<string, string>();
  const links: Relation[] = [];
  for (const [from, { registers }] of tables) {
    const candidates = new Map<string, string[]>();
    for (const [column, { id }] of registers) {
      const columns = candidates.get(id) ?? [];
      columns.push(column);
      candidates.set(id, columns);
    }
    for (const [id, columns] of candidates) {
      // An explicit projection can include other levels of a classification.
      // Keep a sole implicit key, but never guess between multiple visible keys.
      const keys = columns.length === 1 ? columns : columns.filter(c => fields.get(from)?.has(c));
      if (keys.length !== 1)
        throw Error(`Multiple keys in ${from} refer to the same register. Specify relations explicitly.`);
      const [column] = keys;
      let to = parents.get(id);
      if (!to) {
        to = "viz_register_" + parents.size;
        while (aliases.has(to)) to += "_";
        parents.set(id, to);
      }
      links.push({ from, to, on: { [column]: "key" } });
    }
  }
  return links;
}

function formatAxes(view: Row, tables: Map<string, Loaded>, defaults: object): Row {
  const out = { ...view };
  for (const k of ["vconcat", "hconcat"])
    if (Array.isArray(view[k])) out[k] = view[k].map(v => object(v) ? formatAxes(v, tables, defaults) : v);
  if (!Array.isArray(view.plot)) return out;
  for (const axis of ["x", "y"]) {
    const format = axis + "TickFormat";
    if (format in view || format in defaults) continue;
    const marks = view.plot.filter(object).filter(m => "mark" in m);
    if (marks.some(m => axis + "1" in m || axis + "2" in m)) continue;
    const maps = marks.filter(m => axis in m).map(m => {
      const from = object(m.data) && m.data.from;
      const field = m[axis];
      if (typeof from === "string" && typeof field === "string") return tables.get(from)?.registers.get(field);
    });
    const first = maps[0];
    if (first && maps.every(r => r?.id === first.id)) {
      // Numeric-looking codes such as "01" are categorical. Preserve explicit scales.
      const type = axis + "Scale";
      if (!(type in view) && !(type in defaults) && marks.some(m => m.mark === (axis === "y" ? "barX" : "barY")))
        out[type] = "band";
      out[format] = (code: unknown) => typeof code === "string" ? first.names.get(code) ?? code : code;
    }
  }
  return out;
}

/** Render a trusted Mosaic spec with public Queria table references. */
export async function renderSpec(el: HTMLElement, source: DatasetSpec, options: DatasetOptions = {}) {
  const { maxRows = 2_000_000, extensions = [autoMargins()], connection, ...rest } = options;
  const fields = references(source);
  const load = loader();
  const tables = new Map<string, Loaded>();
  const diagnostics: Record<string, TableDiagnostics> = Object.create(null);
  const data: NonNullable<Spec["data"]> = Object.create(null);
  await Promise.all(Object.entries(source.data).map(async ([name, value]) => {
    if (typeof value === "object" && value && "dataset" in value) {
      const result = await load(value as TableRef, fields.get(name) ?? new Set(), maxRows);
      tables.set(name, { registers: result.registers, commit: result.commit });
      diagnostics[name] = { rows: result.rows.length, labels: result.labels };
      data[name] = result.rows;
    } else data[name] = value;
  }));
  const spec = { ...formatAxes(source, tables, source.plotDefaults ?? {}), data } as Spec;
  const plans = extensions.some(e => e.kind === "relations")
    ? extensions
    : [...extensions, relations(edges(tables, new Set(Object.keys(data)), fields))];
  const owned = connection ? undefined : viewerConnection();
  try {
    const view = await draw(el, spec, {
      ...rest, connection: connection ?? owned,
      extensions: plans.map(e => e.kind === "relations"
        ? { kind: e.kind, prepare: s => e.prepare(s, true) }
        : e),
    });
    view.signal.addEventListener("abort", () => owned?.dispose(), { once: true });
    return Object.assign(view, {
      diagnostics,
      commits: Object.fromEntries([...tables].map(([name, t]) => [name, t.commit])),
    });
  } catch (error) {
    owned?.dispose();
    throw error;
  }
}

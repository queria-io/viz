import { parse } from "yaml";

type Row = Record<string, unknown>;
type ModelKey = { column: string; dependency?: string; table: string; key: string };
const object = (x: unknown): x is Row => !!x && typeof x === "object" && !Array.isArray(x);
const rows = (x: unknown): Row[] => Array.isArray(x) ? x.filter(object) : [];

// Repeated names cannot identify a dataset or field unambiguously.
function named(items: unknown) {
  const result = new Map<string, Row | undefined>();
  for (const item of rows(items)) {
    if (typeof item.name === "string" && item.name)
      result.set(item.name, result.has(item.name) ? undefined : item);
  }
  return result;
}

/** Extract direct, single-column references only. Never execute model expressions. */
export function modelKeys(yaml: string, table: string): ModelKey[] {
  let model: unknown;
  try {
    model = parse(yaml, { maxAliasCount: 0, uniqueKeys: true, logLevel: "silent" });
  } catch {
    return [];
  }
  if (!object(model)) return [];
  const datasets = named(model.datasets);
  function side(name: unknown, fields: unknown) {
    const ds = typeof name === "string" && datasets.get(name);
    if (!ds || !object(ds.source) || ds.source.kind !== "table") return;
    const id = ds.source.identifier;
    if (!Array.isArray(id) || ![2, 3].includes(id.length) ||
        !id.every(s => typeof s === "string" && /^[a-z_]\w*$/i.test(s))) return;
    if (!Array.isArray(fields) || fields.length !== 1) return;
    const expr = named(ds.fields).get(fields[0])?.expression;
    if (!object(expr) || typeof expr.sql !== "string") return;
    const match = /^(?:"([a-z_]\w*)"|([a-z_]\w*))$/i.exec(expr.sql.trim());
    if (!match) return;
    return { table: id.slice(-2).join("."), dependency: id.length === 3 ? id[0] : undefined, key: match[1] ?? match[2] };
  }
  const keys = new Map<string, ModelKey | undefined>();
  for (const relation of rows(model.relationships)) {
    const { cardinality = "ManyToOne" } = relation;
    if (cardinality !== "ManyToOne" && cardinality !== "OneToOne" && cardinality !== "OneToMany") continue;
    const a = side(relation.from, relation.from_columns);
    const b = side(relation.to, relation.to_columns);
    const [child, parent] = cardinality === "OneToMany" ? [b, a] : [a, b];
    if (!child || child.dependency || child.table !== table || !parent) continue;
    const column = child.key;
    keys.set(column, keys.has(column) ? undefined : { column, ...parent });
  }
  return [...keys.values()].filter((key): key is ModelKey => !!key);
}

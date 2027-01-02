import { connect, type Connection, type Manifest, type Resource, type Dependency } from "fdl-modern";
import { modelKeys } from "./model.js";
import { readRows, type RowFilter } from "./read.js";

export type TableRef = { dataset: string; table: string; select?: string[]; where?: RowFilter };
export type LabelDiagnostic =
  | { column: string; reason: "no-reference" | "invalid-register" }
  | { column: string; reason: "resolved" | "unmatched-codes"; unmatched: number };
export type TableDiagnostics = { rows: number; labels: LabelDiagnostic[] };

type Schema = {
  fields: { name: string }[];
  primaryKey?: string[];
  foreignKeys?: { fields: string[]; reference: { resource: string; fields: string[] } }[];
};
type Package = { db: Connection; manifest: Manifest };
type Register = { id: string; names: Map<string, string> };
const qualified = /^[a-z0-9_][a-z0-9_.-]*\/[a-z0-9_][a-z0-9_.-]*$/i;

function resource(pkg: Package, table: string) {
  const t = pkg.manifest.resources.find(r => r.name === table && r.type === "table");
  if (!t || !t.schema) throw Error(`Unknown table ${table} in ${pkg.manifest.name}`);
  return t as Resource & { schema: Schema };
}

async function open(name: string, version?: string): Promise<Package> {
  if (!qualified.test(name)) throw Error("Expected a public dataset such as queria/lg_code");
  const db = await connect(name, { version });
  return { db, manifest: await db.describe() };
}

function dictionary(rows: Record<string, unknown>[], key: string, label: string) {
  const names = new Map<string, string>();
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const row of rows) {
    const code = row[key], title = row[label];
    if (typeof code !== "string" || !code.trim() || names.has(code) || typeof title !== "string" || !title.trim())
      throw Error("Expected unique string codes and non-empty register labels");
    if (seen.has(title)) repeated.add(title);
    seen.add(title);
    names.set(code, title);
  }
  for (const [code, title] of names) if (repeated.has(title)) names.set(code, title + " (" + code + ")");
  return names;
}

// Only share package snapshots and dictionaries within one render.
export function loader() {
  const packages = new Map<string, Promise<Package>>();
  const dictionaries = new Map<string, Promise<Map<string, string>>>();
  const models = new Map<string, Promise<string>>();
  function load(ref: string) {
    const [name, version, ...extra] = ref.split("@");
    if (extra.length || version === "") throw Error("Invalid dataset version");
    if (!packages.has(ref)) packages.set(ref, open(name, version));
    return packages.get(ref)!;
  }

  async function target(pkg: Package, dependency?: string) {
    if (!dependency) return pkg;
    // Releases from FDL 0.55 still carry the same pins under fdl:dependencies.
    // Newer readers only recognize dependencies. Never merge conflicting lists.
    let pin: Dependency | undefined;
    const legacy = pkg.manifest["fdl:dependencies"];
    if (legacy !== undefined) {
      if (!Array.isArray(legacy) || "dependencies" in pkg.manifest) throw Error("Invalid dependency lists");
      const matches = legacy.filter(entry => entry?.name === dependency);
      if (matches.length === 1) pin = matches[0];
    } else {
      const deps = await pkg.db.dependencies();
      if (Object.hasOwn(deps, dependency)) pin = deps[dependency];
    }
    const prefix = "https://data.queria.io/datasets/";
    if (!pin || !/^[a-f0-9-]{36}$/.test(pin.commit) || typeof pin.url !== "string" || !pin.url.startsWith(prefix) || !pin.url.endsWith("/"))
      throw Error(`Expected a public Queria dependency: ${dependency}`);
    const name = pin.url.slice(prefix.length, -1);
    if (!qualified.test(name)) throw Error("Invalid dependency name");
    const parent = await load(name + "@" + pin.commit);
    const { db } = parent;
    if (db.hash !== pin.hash || db.id !== pin.id || db.version !== pin.version || db.commit !== pin.commit)
      throw Error(`Dependency pin mismatch: ${dependency}`);
    return parent;
  }

  return async (ref: TableRef, fields: Set<string>, maxRows: number) => {
    const pkg = await load(ref.dataset);
    const table = resource(pkg, ref.table);
    const schema = table.schema;
    const columns = ref.select ?? schema.fields.map(f => f.name).filter(name => fields.has(name));
    if (!columns.length) throw Error(`No columns found for ${ref.table}. Supply select for expressions.`);
    for (const field of Object.keys(ref.where ?? {}))
      if (!schema.fields.some(f => f.name === field)) throw Error(`Unknown filter column ${ref.table}.${field}`);
    const keys: ReturnType<typeof modelKeys> = (schema.foreignKeys ?? []).flatMap(({ fields, reference }) =>
      fields.length === 1 && reference.fields.length === 1
        ? [{ column: fields[0], table: reference.resource, key: reference.fields[0] }]
        : []);
    const own = table["queria:register"] as { column: string } | undefined;
    if (own) keys.push({ column: own.column, table: ref.table, key: own.column });
    for (const r of pkg.manifest.resources) {
      if (!/\.ossie\.ya?ml$/.test(r.name)) continue;
      if (typeof r.bytes !== "number" || r.bytes > 1024 * 1024) throw Error("Expected an Ossie file of at most 1 MiB");
      const id = JSON.stringify([pkg.db.catalogUrl, r.name]);
      if (!models.has(id)) models.set(id, pkg.db.resource(r.name).text());
      keys.push(...modelKeys(await models.get(id)!, ref.table));
    }
    const registers = new Map<string, Register>();
    for (const k of keys) {
      if (!columns.includes(k.column)) continue;
      const parent = await target(pkg, k.dependency);
      const master = resource(parent, k.table);
      const reg = master["queria:register"] as { column: string; label: string } | undefined;
      if (reg?.column !== k.key || master.schema.primaryKey?.length !== 1 || master.schema.primaryKey[0] !== k.key) continue;
      const id = JSON.stringify([parent.db.catalogUrl, k.table, k.key]);
      if (registers.has(k.column) && registers.get(k.column)!.id !== id)
        throw Error(`Ambiguous register: ${ref.table}.${k.column}`);
      if (!dictionaries.has(id)) dictionaries.set(id,
        readRows(parent.db, k.table, [k.key, reg.label], 10000).then(rows => dictionary(rows, k.key, reg.label)));
      registers.set(k.column, { id, names: await dictionaries.get(id)! });
    }
    const rows = await readRows(pkg.db, ref.table, columns, maxRows, ref.where);
    const labels = columns.map((column): LabelDiagnostic => {
      const register = registers.get(column);
      if (!register) {
        return { column, reason: keys.some(k => k.column === column) ? "invalid-register" : "no-reference" };
      }
      let unmatched = 0;
      for (const row of rows) {
        const value = row[column];
        if (value != null && (typeof value !== "string" || !register.names.has(value))) unmatched++;
      }
      return { column, reason: unmatched ? "unmatched-codes" : "resolved", unmatched };
    });
    return { rows, registers, labels, commit: pkg.db.commit };
  };
}

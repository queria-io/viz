import type { TableConnection } from "../connection.js";

let id = 0;
export const privateSchema = () => `q_replay_${++id}`;

export function splitArrays<T>(data: Record<string, T>) {
  const arrays = new Map<string, unknown[]>();
  const definitions = { ...data };
  for (const [name, rows] of Object.entries(data)) {
    if (!Array.isArray(rows)) continue;
    arrays.set(name, rows);
    delete definitions[name];
  }
  return { arrays, definitions };
}

function kind(value: unknown, path: string) {
  if (value == null) return "NULL";
  if (typeof value === "boolean") return "BOOLEAN";
  if (typeof value === "string") return "VARCHAR";
  if (value instanceof Date && Number.isFinite(+value)) return "TIMESTAMP_MS";
  if (typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER)
    return Number.isInteger(value) && Math.abs(value) < 2 ** 31 ? "INTEGER" : "DOUBLE";
  throw Error(`Expected a string, finite safe number, boolean, Date or null at ${path}`);
}

// Validate before encoding: Arrow inference alone can silently coerce mixed columns.
function inspect(name: string, rows: unknown[]) {
  if (!rows.length) throw Error(`Cannot infer columns for empty array "${name}"`);
  const types: Record<string, string> = Object.create(null);
  const seen = new Set<string>();
  for (const [i, row] of rows.entries()) {
    if (!row || typeof row !== "object" || Array.isArray(row) || row instanceof Date)
      throw Error(`Expected a record at ${name}[${i}]`);
    for (const [key, value] of Object.entries(row)) {
      const previous = types[key];
      if (!previous) {
        if (!key || key in Object.prototype || seen.has(key.toLowerCase()))
          throw Error(`Invalid column "${key}" in "${name}"`);
        seen.add(key.toLowerCase());
      }
      const type = kind(value, `${name}[${i}].${key}`);
      if (!previous || previous === "NULL") types[key] = type;
      else if (previous !== type && type !== "NULL") {
        if (![previous, type].every(t => t === "INTEGER" || t === "DOUBLE"))
          throw Error(`Mixed types at ${name}[${i}].${key}`);
        types[key] = "DOUBLE";
      }
    }
  }
  if (!seen.size) throw Error(`No columns in "${name}"`);
  return types;
}

export async function loadArrays(arrays: Map<string, unknown[]>, db: Partial<TableConnection> | undefined, schema: string) {
  if (!db?.loadTable) throw Error("Named arrays need a connection with loadTable, such as viewerConnection()");
  const { encode } = await import("../sql/arrow-types.js");
  const names = new Set<string>();
  for (const [name, rows] of arrays) {
    if (!/^\w+$/.test(name) || name in Object.prototype || names.has(name.toLowerCase()))
      throw Error(`Invalid or duplicate table name "${name}"`);
    names.add(name.toLowerCase());
    const types = inspect(name, rows);
    const ipc = encode(rows as Record<string, unknown>[], Object.keys(types), types);
    await db.loadTable(name, ipc, { schema });
  }
}

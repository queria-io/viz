import type { Connection } from "fdl-modern";

const identifier = /^[a-z_][a-z0-9_]*$/i;

type Scalar = string | number | boolean;
export type RowFilter = Readonly<Record<string, Scalar | readonly Scalar[]>>;

// FDL accepts SQL text only. Quote strings as SQL literals, including codes
// with leading zeros, and never interpolate expressions or arbitrary objects.
function literal(value: unknown): string {
  if (typeof value === "string") return "'" + value.replaceAll("'", "''") + "'";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number" && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)))
    return String(value);
  throw Error("Expected a string, boolean or finite number with safe integer precision in where");
}

function predicate(where: RowFilter): string {
  if (!where || typeof where !== "object" || (Object.getPrototypeOf(where) !== Object.prototype && Object.getPrototypeOf(where) !== null))
    throw Error("Expected a where object");
  const terms = Object.entries(where).map(([column, value]) => {
    if (!identifier.test(column)) throw Error("Expected plain column names in where");
    if (!Array.isArray(value)) return `"${column}" = ${literal(value)}`;
    if (!value.length) throw Error("Expected a non-empty list in where");
    return `"${column}" IN (${Array.from(value, literal).join(", ")})`;
  });
  return terms.length ? " WHERE " + terms.join(" AND ") : "";
}

/** Project columns on a pinned FDL connection without silently truncating input. */
export async function readRows(
  db: Pick<Connection, "query">,
  table: string,
  columns: readonly string[],
  maxRows: number,
  where: RowFilter = {},
): Promise<Record<string, unknown>[]> {
  const parts = table.split(".");
  if (parts.length !== 2 || !parts.every(part => identifier.test(part)))
    throw Error("Expected a table name such as main.products");
  if (!columns.every(c => typeof c === "string" && identifier.test(c)))
    throw Error("Expected plain column names");
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || !Number.isSafeInteger(maxRows + 1))
    throw Error("Expected a positive safe maxRows limit");

  const projection = columns.map(c => `"${c}"`).join(", ") || "*";
  const result = await db.query(`SELECT ${projection} FROM "${table}"${predicate(where)} LIMIT ${maxRows + 1}`);
  const rows = await result.toArray();
  if (rows.length > maxRows) throw Error(`${table} exceeds maxRows (${maxRows})`);

  // Named arrays must not silently lose precision when converted to Arrow.
  for (const row of rows) {
    for (const key of result.columns) {
      const value = row[key];
      if (typeof value === "bigint") {
        const n = Number(value);
        if (!Number.isSafeInteger(n)) throw Error(`Unsafe integer at ${table}.${key}`);
        row[key] = n;
      }
    }
  }
  return rows;
}

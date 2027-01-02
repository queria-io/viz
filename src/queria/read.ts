import type { Connection } from "fdl-modern";

const identifier = /^[a-z_][a-z0-9_]*$/i;

/** Project columns on a pinned FDL connection without silently truncating input. */
export async function readRows(
  db: Pick<Connection, "query">,
  table: string,
  columns: readonly string[],
  maxRows: number,
): Promise<Record<string, unknown>[]> {
  const parts = table.split(".");
  if (parts.length !== 2 || !parts.every(part => identifier.test(part)))
    throw Error("Expected a table name such as main.products");
  if (!columns.every(c => typeof c === "string" && identifier.test(c)))
    throw Error("Expected plain column names");
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || !Number.isSafeInteger(maxRows + 1))
    throw Error("Expected a positive safe maxRows limit");

  const projection = columns.map(c => `"${c}"`).join(", ") || "*";
  const result = await db.query(`SELECT ${projection} FROM "${table}" LIMIT ${maxRows + 1}`);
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

import { Table, tableFromArrays, tableFromIPC, tableToIPC } from "@uwdata/flechette";
import { expect, it, vi } from "vitest";
import { viewerConnection } from "./runtime.js";
import { recordedTable } from "./runtime-table.js";

const scope = { schema: "q_view" };
const points = (g = [3, 1, 3, 2]) => tableToIPC(tableFromArrays({
  g: Int32Array.from(g), x: Float64Array.from(g, (_, i) => i + 0.5),
}, { maxBatchRows: 2 }), { format: "stream" })!;
const counts = "SELECT g, COUNT(g) AS n FROM t GROUP BY g ORDER BY g";
const toggle = counts.replace(" FROM", ", g IN (2,3) AS active FROM");

it("projects multiple batches, counts and toggles without reading rows or borrowing the input", async () => {
  const db = viewerConnection();
  const bytes = points();
  const toRows = vi.spyOn(Table.prototype, "toArray");
  try {
    await db.loadTable("t", bytes, scope);
    bytes.fill(0);
    const before = await db.arrow("SELECT x, g FROM t", scope);
    const histogram = await db.arrow(counts, scope);
    const flags = await db.arrow(toggle, scope);
    const filtered = await db.arrow("SELECT x, g FROM t WHERE g IN (2,3,3)", scope);
    const missing = await db.arrow("SELECT x, g FROM t WHERE g IN (8)", scope);
    expect(toRows).not.toHaveBeenCalled();
    const table = tableFromIPC(before);
    expect(table.getChild("x")?.toArray()).toEqual(Float64Array.of(0.5, 1.5, 2.5, 3.5));
    expect(tableFromIPC(histogram, { useBigInt: true }).getChild("n")?.toArray()).toEqual(BigInt64Array.of(1n, 1n, 2n));
    expect(Array.from(tableFromIPC(flags).getChild("active")!)).toEqual([false, true, true]);
    expect(tableFromIPC(filtered).getChild("x")?.toArray()).toEqual(Float64Array.of(0.5, 2.5, 3.5));
    expect(tableFromIPC(missing).numRows).toBe(0);
    expect(tableFromIPC(missing).schema.fields).toEqual(table.schema.fields);
  } finally {
    toRows.mockRestore();
    db.dispose();
  }
});

it("streams rows for general SQL and preserves existing data on INSERT", async () => {
  const db = viewerConnection();
  const read = async (sql: string) => tableFromIPC(await db.arrow(sql, scope)).toArray().map(r => ({ ...r }));
  await db.loadTable("t", points(), scope);
  await db.loadTable("u", points([3]), scope);
  expect(await read("SELECT t.x FROM t JOIN u ON t.g=u.g ORDER BY t.x DESC")).toEqual([{ x: 2.5 }, { x: 0.5 }]);
  expect(await read("SELECT sum(x) AS total FROM t")).toEqual([{ total: 8 }]);
  await db.arrow(counts, scope);
  await db.arrow('INSERT INTO "t" VALUES (3,4.5)', scope);
  expect(await read(counts)).toEqual([{ g: 1, n: 1 }, { g: 2, n: 1 }, { g: 3, n: 3 }]);
  db.dispose();
});

it("keeps the histogram local and falls back for high cardinality", async () => {
  const db = viewerConnection();
  const other = { schema: "q_other" };
  await db.loadTable("t", points([3, 3]), scope);
  await db.arrow(counts, scope);
  await db.loadTable("t", points([1]), other);
  expect(tableFromIPC(await db.arrow(toggle, other)).get(0)?.n).toBe(1);
  await db.loadTable("t", points(Array.from({ length: 4097 }, (_, i) => i)), scope);
  expect(tableFromIPC(await db.arrow(toggle, scope)).numRows).toBe(4097);
  db.dispose();
});

it("uses the existing decoder for nullable or mixed inputs", () => {
  for (const x of [[0.5, null], ["x", "y"]]) {
    const ipc = tableToIPC(tableFromArrays({ g: Int32Array.of(0, 1), x }), { format: "stream" })!;
    expect(recordedTable(ipc)).toHaveProperty("rows");
  }
});

it("retains the types of empty matches and keeps signed keys in numeric order", async () => {
  const db = viewerConnection();
  const g = [-2147483648, 42, 9, 2147483647, 9];
  await db.loadTable("t", points(g), scope);
  const result = tableFromIPC(await db.arrow(counts, scope));
  expect(result.getChild("g")?.toArray()).toEqual(Int32Array.of(-2147483648, 9, 42, 2147483647));
  expect(Array.from(result.getChild("n")!)).toEqual([1, 2, 1, 1]);
  const none = tableFromIPC(await db.arrow("SELECT g FROM t WHERE g IN (0)", scope));
  expect(none.numRows).toBe(0);
  expect(none.schema.fields[0].type).toEqual(result.schema.fields[0].type);
  await db.loadTable("t", points([2]), scope);
  expect(tableFromIPC(await db.arrow(toggle, scope)).get(0)?.active).toBe(true);
  db.dispose();
});

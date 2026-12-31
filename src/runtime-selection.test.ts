import { tableFromIPC } from "@uwdata/flechette";
import { expect, it, vi } from "vitest";
import { encode } from "./sql/arrow-types.js";
import { viewerConnection } from "./runtime.js";
import { ViewerSelections } from "./runtime-selection.js";

const scope = { schema: "first" };
const counts = 'SELECT "g", count("g") AS "y" FROM "places" AS "source" GROUP BY "g" ORDER BY "g"';
const selected = counts.replace(" FROM", ', ("g" IN (2,3)) AS "__" FROM');
const points = 'SELECT "y", "x" FROM "places" WHERE ("g" IN (2,3))';
const data = (groups: (number | null)[]) =>
  encode(groups.map((g, x) => ({ g, x, y: x === 1 ? null : 1.25 + x })), ["g", "x", "y"],
    { g: "INTEGER", x: "DOUBLE", y: "DOUBLE" });
const read = (bytes: Uint8Array) => tableFromIPC(bytes).toArray().map(row => ({ ...row }));

it("reuses the ordered counts and filters only the matching source rows", async () => {
  const db = viewerConnection();
  const plans = vi.spyOn(ViewerSelections.prototype, "plan");
  try {
    await db.loadTable("places", data([2, 3, 1, 2]), scope);
    const cold = await db.arrow(selected, scope);
    await db.arrow(counts, scope);
    const warm = await db.arrow(selected, scope);
    expect(warm).toEqual(cold);
    expect(read(warm)).toEqual([{ g: 1, y: 1, __: false }, { g: 2, y: 2, __: true }, { g: 3, y: 1, __: true }]);
    expect(read(await db.arrow(points, scope))).toEqual([{ y: 1.25, x: 0 }, { y: null, x: 1 }, { y: 4.25, x: 3 }]);
    expect(plans.mock.results.map(r => r.value && Object.keys(r.value)[0])).toEqual([undefined, "remember", "result", "result"]);
    const empty = tableFromIPC(await db.arrow(points.replace("2,3", "9"), scope));
    expect(empty.numRows).toBe(0);
    expect(empty.schema.fields.map(f => f.name)).toEqual(["y", "x"]);
  } finally {
    plans.mockRestore();
    db.dispose();
  }
});

it("keeps caches private to the loaded table and preserves nullable COUNT inputs", async () => {
  const db = viewerConnection();
  const other = { schema: "other" };
  await db.loadTable("places", data([1, 1]), scope);
  await db.arrow(counts, scope);
  await db.loadTable("places", data([2]), other);
  expect(read(await db.arrow(selected, other))).toEqual([{ g: 2, y: 1, __: true }]);
  await db.loadTable("places", data([null, 3]), scope);
  const before = await db.arrow(selected, scope);
  await db.arrow(counts, scope);
  expect(await db.arrow(selected, scope)).toEqual(before);
  expect(read(before).map(r => r.y)).toEqual([1, 0]);
  expect(read(await db.arrow(points, scope))).toEqual([{ y: null, x: 1 }]);
  await db.loadTable("places", data([3, 3]), scope);
  expect(read(await db.arrow(selected, scope))).toEqual([{ g: 3, y: 2, __: true }]);
  db.dispose();
});

it("keeps limits, other predicates, different aggregates and temporary tables on the SQL path", async () => {
  const db = viewerConnection();
  await db.loadTable("places", data([3, 3, 1]), scope);
  await db.arrow(counts, scope);
  const plans = vi.spyOn(ViewerSelections.prototype, "plan");
  try {
    expect(read(await db.arrow(points + " LIMIT 1", scope))).toHaveLength(1);
    expect(read(await db.arrow(points.replace(" IN", " NOT IN"), scope))).toEqual([{ y: 3.25, x: 2 }]);
    expect(read(await db.arrow(selected.replace("count", "sum"), scope)).map(r => r.y)).toEqual([1, 6]);
    expect(read(await db.arrow(selected.replace(" GROUP", " WHERE g=1 GROUP"), scope))).toHaveLength(1);
    await db.arrow("CREATE TEMP TABLE copy AS SELECT * FROM places", scope);
    expect(read(await db.arrow(points.replace("places", "copy"), scope))).toHaveLength(2);
    expect(plans.mock.results.every(r => r.value === undefined)).toBe(true);
  } finally {
    plans.mockRestore();
    db.dispose();
  }
});

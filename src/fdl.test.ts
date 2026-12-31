import { tableFromIPC } from "@uwdata/flechette";
import { afterEach, expect, it, vi } from "vitest";
import { fdlConnection, sqlConnection, type Input } from "./fdl.js";

const ref: Input = { alias: "raw", dataset: "towns", version: "1.2.0", table: "main.people" };
const read = (bytes: Uint8Array) =>
  tableFromIPC(bytes)
    .toArray()
    .map((r) => ({ ...r }));
afterEach(() => {
  vi.unstubAllGlobals();
});

it("rejects invalid references, ambiguous aliases and aborted loads before fetching", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  for (const change of [{ dataset: ".." }, { version: "latest" }, { limit: 0 }, { alias: "constructor" }])
    await expect(fdlConnection([{ ...ref, ...change }])).rejects.toThrow();
  await expect(fdlConnection([ref, { ...ref, alias: "RAW" }])).rejects.toThrow();
  await expect(fdlConnection([ref, { ...ref, alias: "second", version: "1.3.0" }])).rejects.toThrow("Conflicting");
  await expect(fdlConnection([ref], { signal: AbortSignal.abort() })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

it("shares the pinned release and preserves the schema of an empty table", async () => {
  const list = { resources: [{ "fdl:commit": "abc", "fdl:version": "1.2.0", path: "datapackage-abc.json" }] };
  const manifest = {
    $schema: "https://example.org/profiles/2/datapackage.json",
    "fdl:commit": "abc",
    resources: [
      { name: "people", "fdl:files": [], schema: { fields: [{ name: "n", "fdl:id": 1, "fdl:type": "int" }] } },
    ],
  };
  const request = vi.fn(async (url: string) =>
    Response.json(String(url).endsWith("/datapackage.json") ? list : manifest),
  );
  vi.stubGlobal("fetch", request);
  const c = await fdlConnection([ref, { ...ref, alias: "second" }]);
  expect(request).toHaveBeenCalledTimes(2);
  expect(await c.sources()).toHaveLength(1);
  expect(read(await c.arrow("DESC raw"))[0]).toMatchObject({ column_type: "INTEGER", column_name: "n" });
  expect(read(await c.arrow("SELECT n FROM raw"))).toEqual([]);
  c.dispose();
  await expect(c.arrow("SELECT 1")).rejects.toThrow("disposed");
  await expect(fdlConnection([{ ...ref, commit: "different" }])).rejects.toThrow("commit");
  await expect(fdlConnection([{ ...ref, columns: ["missing"] }])).rejects.toThrow("column");
});

it("isolates document tables, rolls back a failed batch and preserves SQL literals", async () => {
  const c = await fdlConnection([]);
  const a = { schema: "q_one" },
    b = { schema: "q_two" };
  await c.arrow(`CREATE OR REPLACE TABLE "t" AS SELECT 'x;::INT' AS label, 3 AS n`, a);
  await c.arrow(`CREATE OR REPLACE TABLE "t" AS SELECT 4 AS n`, b);
  await expect(
    c.arrow('CREATE OR REPLACE TABLE "t" AS SELECT 9 AS n; CREATE TABLE u AS SELECT * FROM missing', a),
  ).rejects.toThrow();
  expect(read(await c.arrow("SELECT * FROM t", a))).toEqual([{ label: "x;::INT", n: 3 }]);
  expect(read(await c.arrow("SELECT * FROM t", b))).toEqual([{ n: 4 }]);
  await expect(c.arrow("DROP TABLE t", a)).rejects.toThrow("Unsupported");
});

it("filters by both keys, ignoring nulls and preserving commas in key values", async () => {
  const c = await fdlConnection([]);
  await c.arrow(
    `CREATE TABLE points AS SELECT * FROM (VALUES ('a,b','c',2),('a','b,c',3),(NULL,'c',4)) AS v(region,category,n)`,
  );
  await c.arrow(`CREATE TABLE chosen AS SELECT * FROM (VALUES ('a,b','c'),(NULL,'c')) AS v(region,category)`);
  expect(
    read(await c.arrow("SELECT n FROM points WHERE (region,category) IN (SELECT region,category FROM chosen)")),
  ).toEqual([{ n: 2 }]);
});

it("rejects writes to loaded tables and refreshes generated aggregates after inserts", async () => {
  const c = sqlConnection({ tables: { raw: { rows: [{ n: 1 }], columns: ["n"], types: { n: "INTEGER" } } } });
  const opts = { schema: "q_test" };
  await expect(c.arrow('INSERT INTO "raw" VALUES (2)', opts)).rejects.toThrow();
  await c.arrow('CREATE OR REPLACE TABLE "t" ("n" INTEGER)', opts);
  const agg =
    'CREATE SCHEMA IF NOT EXISTS "q_test"; CREATE TABLE IF NOT EXISTS "q_test"."preagg_x" AS SELECT COUNT(*) AS n FROM t';
  for (const n of [1, 2]) {
    await c.arrow('INSERT INTO "t" VALUES (1)', opts);
    await c.arrow(agg, opts);
    expect(Number(read(await c.arrow("SELECT n FROM preagg_x", opts))[0].n)).toBe(n);
  }
});

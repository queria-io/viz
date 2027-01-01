import { tableFromIPC } from "@uwdata/flechette";
import { expect, it, vi } from "vitest";
import { encode } from "./sql/arrow-types.js";
import { viewerConnection } from "./runtime.js";

it("uses inline VALUES and credits offline with one private table per viewer", async () => {
  const source = { qualified_name: "demo/prices", catalog_url: "https://data.example/rest/commit" };
  const first = viewerConnection({ sources: [source] });
  const second = viewerConnection();
  const fetch = vi.fn(() => { throw new Error("unexpected request"); });
  vi.stubGlobal("fetch", fetch);
  try {
    source.qualified_name = "changed";
    expect(await first.sources()).toMatchObject([{ qualified_name: "demo/prices" }]);
    expect(await second.sources()).toEqual([]);
    const create = 'CREATE OR REPLACE TABLE "regional" AS SELECT CAST(c0 AS VARCHAR) AS "pref", ' +
      'CAST(c1 AS BIGINT) AS "viz_sum_price" FROM (VALUES ';
    await first.arrow(create + "('13','109753693233'),('27','42')) AS v(c0,c1)");
    await second.arrow(create + "('13','17')) AS v(c0,c1)");
    const query = 'SELECT "pref", sum("viz_sum_price") AS "y" FROM "regional" AS "source" ' +
      'WHERE ("pref" IN (\'13\')) GROUP BY "pref"';
    const read = async (db: typeof first) => tableFromIPC(await db.arrow(query)).toArray().map(row => ({ ...row }));
    expect(await read(first)).toEqual([{ pref: "13", y: 109753693233 }]);
    first.dispose();
    await expect(first.arrow(query)).rejects.toThrow(/disposed/);
    expect(await read(second)).toEqual([{ pref: "13", y: 17 }]);
    await expect(second.arrow("SELECT * FROM unregistered")).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    first.dispose();
    second.dispose();
  }
});

it("closes temporary tables on abort and refuses an already aborted signal", async () => {
  const controller = new AbortController();
  const { signal } = controller;
  const db = viewerConnection({ signal });
  controller.abort();
  await expect(db.arrow("SELECT 1")).rejects.toThrow(/disposed/);
  expect(() => viewerConnection({ signal })).toThrow();
});

it("restores IPC types for projected rows, typed nulls and empty tables", async () => {
  const db = viewerConnection();
  const scope = { schema: "q_doc" };
  const types = {
    area: "VARCHAR", price: "DOUBLE", day: "DATE", cost: "DECIMAL(12,2)", n: "BIGINT", rank_id: "INTEGER",
    fraction: "FLOAT", flag: "BOOLEAN", instant: "TIMESTAMP", small: "USMALLINT", absent: "NULL",
  };
  const columns = Object.keys(types);
  const row = {
    area: "13", price: 12.125, day: Date.UTC(2026, 5, 1), cost: "-1.15", n: 109753693233, rank_id: 9,
    fraction: 0.25, flag: true, instant: -1234567n, small: 65535, absent: null,
  };
  const missing = Object.fromEntries(columns.map(k => [k, null]));
  for (const rows of [[row, missing], [missing], []]) {
    const ipc = encode(rows, columns, types, { castDecimalToDouble: false });
    await db.loadTable("regional", ipc, scope);
    const result = await db.arrow("SELECT * FROM regional", scope);
    const options = { useDecimalInt: true, useBigInt: true, useBigIntTimestamp: true };
    const restored = tableFromIPC(result, options);
    const original = tableFromIPC(ipc, options);
    expect(restored.schema.fields).toEqual(original.schema.fields);
    expect(restored.toArray().map(x => ({ ...x }))).toEqual(original.toArray().map(x => ({ ...x })));
  }
  db.dispose();
});

it("replaces tables only in the named schema and invalidates dependent pre-aggregates", async () => {
  const db = viewerConnection();
  const a = { schema: "q_a" }, b = { schema: "q_b" };
  const load = (n: number, scope = a) => db.loadTable("regional", encode([{ n }], ["n"], { n: "INTEGER" }), scope);
  const query = async (scope: typeof a) => {
    await db.arrow(`CREATE SCHEMA IF NOT EXISTS "${scope.schema}"; CREATE TABLE IF NOT EXISTS "${scope.schema}"."preagg_n" AS SELECT n FROM regional`, scope);
    return tableFromIPC(await db.arrow("SELECT n FROM preagg_n", scope)).toArray()[0].n;
  };
  await load(13);
  await load(27, b);
  expect(await query(a)).toBe(13);
  await load(42);
  expect(await query(a)).toBe(42);
  expect(await query(b)).toBe(27);
  await expect(db.arrow("SELECT * FROM regional")).rejects.toThrow();
  db.dispose();
  await expect(load(10)).rejects.toThrow(/disposed/);
});

it("rejects recorded values that would lose precision without overwriting the previous table", async () => {
  const db = viewerConnection();
  const scope = { schema: "q_doc" };
  const ipc = (n: string, type: string) => encode([{ n }], ["n"], { n: type }, { castDecimalToDouble: false });
  await db.loadTable("t", ipc("0.10", "DECIMAL(8,2)"), scope);
  for (const [n, type] of [["9007199254740993", "BIGINT"], ["9007199254740993.11", "DECIMAL(20,2)"]]) {
    await expect(db.loadTable("t", ipc(n, type), scope)).rejects.toThrow(/Unsafe/);
  }
  await expect(db.loadTable("t", ipc("90071992547409.91", "DECIMAL(16,2)"), scope)).rejects.toThrow(/Inexact/);
  await expect(db.loadTable("__proto__", ipc("1", "BIGINT"), scope)).rejects.toThrow(/name/);
  const res = await db.arrow("SELECT SUM(n) AS total FROM t", scope);
  expect(tableFromIPC(res, { useDecimalInt: true }).toArray()[0].total).toBe(10n);
  db.dispose();
});

it("queries Mosaic's materialized brush bins on both axes within the replay schema", async () => {
  const db = viewerConnection();
  const scope = { schema: "q_replay_1" };
  const run = (sql: string) => db.arrow(sql, scope);
  try {
    await run('CREATE OR REPLACE TABLE "prices" AS SELECT * FROM (VALUES ' +
      "(2016,13,5),(2017,13,10),(2017,13,20),(2023,13,40),(2024,13,80),(2017,27,160),(NULL,13,320)) t(yr,region,n)");
    const create = `CREATE SCHEMA IF NOT EXISTS "q_replay_1";
CREATE TABLE IF NOT EXISTS "q_replay_1"."preagg_bins" AS SELECT sum("n") AS "pre_n",
(floor(((64.92857142857143)::DOUBLE * ("yr" - (2012.5)::DOUBLE))))::INTEGER AS "active0",
(floor(((2)::DOUBLE * ("region" - (0.5)::DOUBLE))))::INTEGER AS "active1"
FROM "prices" AS "source" GROUP BY "active0", "active1"`;
    await run(create);
    const bin = (year: number) => `(floor(((64.92857142857143)::DOUBLE * (${year} - (2012.5)::DOUBLE))))::INTEGER`;
    const total = async (end: number) => {
      const bytes = await run(`SELECT sum("pre_n") AS "total" FROM "q_replay_1"."preagg_bins"
        WHERE "active0" BETWEEN ${bin(2016.64301430143)} AND ${bin(end)} AND "active1" BETWEEN 24 AND 26`);
      return tableFromIPC(bytes).toArray()[0].total;
    };
    expect(await total(2023.3426842684266)).toBe(70);
    await run(create);
    expect(await total(2017.9829482948294)).toBe(30);
  } finally {
    db.dispose();
  }
});

import { tableFromIPC } from "@uwdata/flechette";
import { afterEach, expect, expectTypeOf, it, vi } from "vitest";
import { fdlConnection, type Input, type FdlOptions } from "./fdl.js";

import { sqlConnection } from "./sql/connection.js";
import { versionsOf } from "./mosaic/connector.js";
import * as fdl from "@queria-io/fdl";

vi.mock("@queria-io/fdl", () => ({ connect: vi.fn() }));

const ref: Input = { alias: "raw", dataset: "queria/towns", version: "1.2.0", table: "main.people" };
const read = (bytes: Uint8Array) =>
  tableFromIPC(bytes)
    .toArray()
    .map((r) => ({ ...r }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("rejects invalid references, ambiguous aliases and aborted loads before fetching", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  for (const change of [
    { dataset: "towns" },
    { dataset: "../towns" },
    { maxRows: -1 },
    { maxRows: 1.5 },
    { handle: "other" },
    { version: "latest" },
    { limit: 0 },
    { alias: "constructor" },
  ])
    await expect(fdlConnection([{ ...ref, ...change }])).rejects.toThrow();
  await expect(fdlConnection([ref, { ...ref, alias: "RAW" }])).rejects.toThrow();
  await expect(fdlConnection([ref, { ...ref, alias: "second", version: "1.3.0" }])).rejects.toThrow("Conflicting");
  await expect(fdlConnection([ref], { signal: AbortSignal.abort() })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

function fixture(rows: { n: number }[]) {
  const commit = "01a2c026-a2aa-77aa-b273-aba3be7f59da";
  const catalogUrl = "https://data.queria.io/datasets/queria/towns/rest/" + commit;
  const query = vi.fn(async (_sql: string) => ({ columns: ["n"], toArray: async () => rows }));
  const open = vi
    .mocked(fdl.connect)
    .mockReset()
    .mockImplementation(async (...args: unknown[]) => {
      const { fetch } = args[1] as { fetch: fdl.Fetch };
      await fetch(catalogUrl + "/v1/namespaces/main/tables/people");
      return { catalogUrl, commit, query } as unknown as fdl.Connection & fdl.MultiConnection;
    });
  vi.stubGlobal("fetch", async () =>
    Response.json({
      metadata: {
        "current-schema-id": 2,
        schemas: [
          { "schema-id": 1, fields: [{ name: "n", type: "string" }] },
          { "schema-id": 2, fields: [{ name: "n", type: "int" }] },
        ],
      },
    }),
  );
  return { commit, catalogUrl, query, open };
}

it("shares the pinned release, exposes its commit and preserves an empty schema", async () => {
  const { commit, catalogUrl, open } = fixture([]);
  const c = await fdlConnection([ref, { ...ref, alias: "second" }]);
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(
    "https://data.queria.io/datasets/queria/towns/",
    expect.objectContaining({ version: ref.version }),
  );
  const sources = await c.sources();
  expect(sources).toHaveLength(1);
  expect(sources[0].versioned_catalog_url).toBe(catalogUrl);
  expect(versionsOf(sources)).toEqual({ "queria/towns": commit });
  expect(read(await c.arrow("DESC raw"))[0]).toMatchObject({ column_type: "INTEGER", column_name: "n" });
  expect(read(await c.arrow("SELECT n FROM raw"))).toEqual([]);
  c.dispose();
  await expect(c.arrow("SELECT 1")).rejects.toThrow("disposed");
  await expect(fdlConnection([{ ...ref, commit: "different" }])).rejects.toThrow("commit");
});

it("reads a projected column and rejects an overflow instead of aggregating partial data", async () => {
  const { query } = fixture([{ n: 1 }, { n: 2 }]);
  const input = { ...ref, columns: ["n"], maxRows: 2 };
  const c = await fdlConnection([input]);
  expect(query.mock.calls[0][0]).toBe('SELECT "n" FROM "main.people" LIMIT 3');
  expect(read(await c.arrow("SELECT n FROM raw ORDER BY n"))).toEqual([{ n: 1 }, { n: 2 }]);
  await expect(fdlConnection([{ ...input, maxRows: 1 }])).rejects.toThrow("exceeds maxRows");
  expect(query.mock.calls[1][0]).toBe('SELECT "n" FROM "main.people" LIMIT 2');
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

it("keeps execution and tracing internals out of the adapter API", () => {
  expectTypeOf<keyof typeof import("./fdl.js")>().toEqualTypeOf<"fdlConnection">();
  expectTypeOf<keyof FdlOptions>().toEqualTypeOf<"signal">();
  expectTypeOf<Input["dataset"]>().toEqualTypeOf<string>();
  expectTypeOf<Extract<keyof Input, "limit" | "handle">>().toEqualTypeOf<never>();
});

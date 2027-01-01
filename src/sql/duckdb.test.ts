import { createRequire } from "node:module";
import { createDuckDB, NODE_RUNTIME, VoidLogger } from "@duckdb/duckdb-wasm/blocking";
import { tableFromIPC } from "@uwdata/flechette";
import { expect, it } from "vitest";
import { sqlConnection } from "./connection.js";

it("matches DuckDB for integer casts, NULL concatenation and decimal predicates", async () => {
  const mainModule = createRequire(import.meta.url).resolve("@duckdb/duckdb-wasm/dist/duckdb-base.wasm");
  const db = await createDuckDB({ base: { mainModule, mainWorker: "" } }, new VoidLogger(), NODE_RUNTIME);
  await db.instantiate();
  db.open({});
  const duck = db.connect();
  const js = sqlConnection({ tables: {} });
  try {
    for (const sql of [
      'SELECT (floor(((64.92857142857143)::DOUBLE * ("year" - (2012.5)::DOUBLE))))::INTEGER AS bucket ' +
        'FROM (VALUES (2012),(2013),(2017),(2026),(NULL)) t("year") ORDER BY bucket NULLS LAST',
      // Mosaic compares pixel bins inclusively. Values on either side of
      // the endpoint can share a bin even though a raw comparison excludes one.
      `SELECT 2017 <= 2016.999 AS exact_match,
              (floor(((64.92857142857143)::DOUBLE * (2017 - (2012.5)::DOUBLE))))::INTEGER <=
              (floor(((64.92857142857143)::DOUBLE * (2016.999 - (2012.5)::DOUBLE))))::INTEGER AS bin_match`,
      `SELECT (floor(((2)::DOUBLE * ("x)" - (1.5)::DOUBLE))))::INTEGER AS a,
              floor((2.75)::DOUBLE)::INTEGER AS b, '((x)::DOUBLE)' AS label
       FROM (VALUES (1)) t("x)") /* )::INTEGER */`,
      "SELECT CAST(1.6 AS INTEGER) AS a, CAST(-1.6 AS INTEGER) AS b, CAST(2.5 AS INT) AS c, CAST(-2.5 AS INT) AS d",
      "SELECT CAST(2.5::DOUBLE AS INT) AS a, CAST(-2.5::DOUBLE AS INT) AS b, CAST(3.5::FLOAT AS INT) AS c",
      "SELECT CAST('2.5' AS BIGINT) AS a, CAST('-2.5' AS BIGINT) AS b, CAST(NULL AS INT) AS c",
      "SELECT concat(NULL,'a',NULL,'b') AS a, concat(NULL,NULL) AS b, 'a'||NULL AS c",
      "SELECT CAST(0.10 AS VARCHAR) AS a, concat('x', -0.10, NULL, 1.00) AS b, 'x'||0.10||'y' AS c",
      "SELECT CAST(0.000000010 AS VARCHAR) AS tiny, CAST(-12.00 AS VARCHAR) AS negative, 0.10||NULL AS missing",
      "SELECT n::VARCHAR AS a, concat(n,'!') AS b, n||'!' AS c FROM (VALUES (0.10),(0.2),(NULL)) t(n) ORDER BY n",
      "SELECT AVG(n) AS n FROM (VALUES (0.1),(0.2)) AS t(n)",
      "SELECT avg(n) AS a FROM (VALUES (0.1),(0.2),(0.4),(NULL)) t(n)",
      "SELECT k, avg(n) AS a FROM (VALUES (1,0.1),(1,0.2),(1,0.4),(1,NULL),(2,NULL)) t(k,n) GROUP BY k ORDER BY k",
      "SELECT avg(n) AS a FROM (VALUES (0.10)) t(n) WHERE n > 1",
      "SELECT n::INT AS i, concat(s,NULL,'!') AS label FROM (VALUES (2.5,'hi'),(-3.5,NULL)) AS t(n,s) ORDER BY i",
      "SELECT 0.1+0.2=0.3 AS a, 1.2-1.1=0.1 AS b, 0.1*0.2=0.02 AS c",
      "SELECT -0.12 < -0.1 AS a, 0.10 >= 0.1 AS b, 0.11 <> 0.110 AS c, 0.2 > NULL AS d",
      "SELECT round(1.005,2)=1.01 AS p, round(-1.005,2)=-1.01 AS n",
      "SELECT sum(n)=0.3 AS ok FROM (VALUES (0.1),(0.2),(NULL)) AS t(n)",
      "SELECT id FROM (VALUES (1,0.1),(2,0.2)) AS t(id,n) WHERE n+0.1=0.3",
    ]) {
      const expected = duck
        .query(sql)
        .toArray()
        .map((r) => ({ ...r }));
      const result = tableFromIPC(await js.arrow(sql), { useBigInt: true })
        .toArray()
        .map((r) => ({ ...r }));
      expect(result, sql).toEqual(expected);
    }
  } finally {
    js.dispose();
    duck.close();
    db.reset();
  }
}, 30000);

it("rejects decimal operations with no lossless execution path", async () => {
  const db = sqlConnection({ tables: {} });
  for (const sql of [
    "SELECT 0.100000000000000000000000000000000000000001 = 0.1 AS ok",
    "SELECT 0.10000000000000001 = 0.1 AS ok",
    "SELECT 0.10000000000000001 + 1 AS n",
    "SELECT 1 AS n WHERE 1.0000000000000001=1",
    "SELECT * FROM (VALUES (0.10000000000000001)) AS t(n)",
    "SELECT 9007199254740991.0 + 0.1 AS n",
  ])
    await expect(db.arrow(sql), sql).rejects.toThrow(/DECIMAL/);
  expect(() =>
    sqlConnection({
      tables: { prices: { columns: ["n"], rows: [{ n: "9007199254740993.01" }], types: { n: "DECIMAL(20,2)" } } },
    }),
  ).toThrow(/DECIMAL/);
});

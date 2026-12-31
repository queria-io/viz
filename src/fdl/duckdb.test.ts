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
      "SELECT CAST(1.6 AS INTEGER) AS a, CAST(-1.6 AS INTEGER) AS b, CAST(2.5 AS INT) AS c, CAST(-2.5 AS INT) AS d",
      "SELECT CAST(2.5::DOUBLE AS INT) AS a, CAST(-2.5::DOUBLE AS INT) AS b, CAST(3.5::FLOAT AS INT) AS c",
      "SELECT CAST('2.5' AS BIGINT) AS a, CAST('-2.5' AS BIGINT) AS b, CAST(NULL AS INT) AS c",
      "SELECT concat(NULL,'a',NULL,'b') AS a, concat(NULL,NULL) AS b, 'a'||NULL AS c",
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
    "SELECT AVG(n) AS n FROM (VALUES (0.1),(0.2)) AS t(n)",
    "SELECT 9007199254740991.0 + 0.1 AS n",
  ])
    await expect(db.arrow(sql), sql).rejects.toThrow(/DECIMAL/);
  expect(() =>
    sqlConnection({
      tables: { prices: { columns: ["n"], rows: [{ n: "9007199254740993.01" }], types: { n: "DECIMAL(20,2)" } } },
    }),
  ).toThrow(/DECIMAL/);
});

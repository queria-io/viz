import { createRequire } from "node:module";
import { createDuckDB, NODE_RUNTIME, VoidLogger } from "@duckdb/duckdb-wasm/blocking";
import { verbatim } from "@uwdata/mosaic-sql";
import { expect, it } from "vitest";
import type { Doc, DocBlock } from "./doc.js";
import { kpiQuery, type KpiOptions } from "./kpi.js";
import { preaggregateDoc } from "./preaggregate.js";

const table = (query: string) => ({ type: "table" as const, query });
const queryOf = (doc: Doc, name: string) => {
  const source = doc.data?.[name];
  if (source?.type !== "table") throw Error(name);
  return source.query;
};
const data = {
  places: table("SELECT DISTINCT region, yr FROM raw"),
  prices: table("SELECT * FROM raw WHERE yr >= 2020"),
  people: table("SELECT region AS area, yr, n FROM raw"),
};
const kpi = (value: KpiOptions["value"], from = "prices"): DocBlock => ({
  type: "spec",
  id: JSON.stringify(value) + from,
  spec: { input: "kpi", from, value },
});
const doc: Doc = {
  data,
  relations: [
    { from: "prices", to: "places", on: { region: "region", yr: "yr" } },
    { from: "people", to: "places", on: { area: "region", yr: "yr" } },
  ],
  blocks: [
    kpi({ avg: "n" }),
    kpi({ count: "n" }),
    kpi({ count: null }),
    kpi({ min: "n" }),
    kpi({ max: "n" }),
    kpi({ sum: "n" }),
    kpi({ sum: "n" }, "people"),
  ],
};
it("preserves composite keys, shares partials and leaves dimensions and the input alone", () => {
  const original = structuredClone(doc);
  const plan = preaggregateDoc(doc);
  expect(plan.data?.places).toBe(data.places);
  const query = queryOf(plan, "prices");
  expect(query).toContain('GROUP BY "region", "yr"');
  expect(query.match(/sum\("n"\)/g)).toHaveLength(1);
  expect(query.match(/count\("n"\)/g)).toHaveLength(1);
  expect(queryOf(plan, "people")).toContain('GROUP BY "area", "yr"');
  expect(doc).toEqual(original);
});

it("matches raw DuckDB aggregates for skewed, NULL-only and empty selections", async () => {
  const mainModule = createRequire(import.meta.url).resolve("@duckdb/duckdb-wasm/dist/duckdb-base.wasm");
  const db = await createDuckDB({ base: { mainModule, mainWorker: "" } }, new VoidLogger(), NODE_RUNTIME);
  await db.instantiate();
  db.open({});
  const duck = db.connect();
  try {
    duck.query(
      "CREATE TABLE raw AS SELECT * FROM (VALUES (1,2019,999),(1,2020,1),(1,2020,3),(1,2020,NULL),(1,2021,11),(2,2020,NULL)) t(region,yr,n)",
    );
    const results = (d: Doc) => {
      for (const name of Object.keys(d.data!))
        duck.query("CREATE OR REPLACE TABLE " + name + " AS " + queryOf(d, name));
      return d.blocks.map((b) => {
        if (b.type !== "spec") throw Error();

        const key = b.spec.from === "people" ? "area" : "region";
        return ["TRUE", key + "=1", key + "=2", key + "=3", "yr=2020"].map(
          (where) => duck.query(String(kpiQuery(b.spec as KpiOptions, verbatim(where)))).get(0)?.value,
        );
      });
    };
    const expected = results(doc);
    expect(expected[0]).toEqual([5, 5, null, null, 2]);
    expect(results(preaggregateDoc(doc))).toEqual(expected);
  } finally {
    duck.close();
    db.reset();
  }
}, 30000);

it("groups all bar axes and avoids partial name collisions", () => {
  const plan = preaggregateDoc({
    data: { prices: data.prices },
    blocks: [
      {
        type: "spec",
        id: "a",
        spec: { plot: [{ mark: "barX", data: { from: "prices" }, y: "yr", x: { count: null } }] },
      },
      {
        type: "spec",
        id: "b",
        spec: { plot: [{ mark: "barY", data: { from: "prices" }, x: "viz_count_rows", y: { max: "n" } }] },
      },
    ],
  });
  expect(queryOf(plan, "prices")).toContain('count(*) AS "viz_count_rows_"');
  expect(queryOf(plan, "prices")).toContain('GROUP BY "yr", "viz_count_rows"');
  expect(plan.blocks[0]).toMatchObject({ spec: { xLabel: "count(*)" } });
  expect(plan.blocks[0]).toMatchObject({ spec: { plot: [{ x: { sum: "viz_count_rows_" } }] } });
});

it("leaves the whole document intact if a consumer could read detail rows", () => {
  for (const extra of [
    kpi({ median: "n" }),
    kpi("n"),
    kpi({ sql: "sum(n)" }),
    { type: "spec" as const, id: "t", spec: { input: "table", from: "prices" } },
  ]) {
    const source = { ...doc, blocks: [...doc.blocks, extra] };
    expect(preaggregateDoc(source)).toBe(source);
  }
  const dynamic = { ...doc, params: { limit: { value: 42 } } };
  expect(preaggregateDoc(dynamic)).toBe(dynamic);
});

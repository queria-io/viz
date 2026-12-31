import { parseSql } from "squirreling";
import { expect, it } from "vitest";
import { icebergType, project, schemaOf, typed } from "./schema.js";

const tables = {
  prices: typed([], { area: "VARCHAR", price: "DECIMAL(12,2)", year: "INTEGER" }),
  areas: typed([], { id: "VARCHAR", residents: "BIGINT" }),
};
const describeQuery = (query: string) => project(parseSql({ query }), { tables, query });

it("translates supported Iceberg types and reports unsupported columns", () => {
  expect(["string", "int", "long", "timestamp", "decimal(18, 2)"].map(icebergType))
    .toEqual(["VARCHAR", "INTEGER", "BIGINT", "TIMESTAMP", "DECIMAL(18,2)"]);
  expect(() => icebergType("decimal(39, 0)")).toThrow("Unsupported Iceberg type");
  expect(() => icebergType("map")).toThrow("Unsupported Iceberg type");
});

it("propagates declared types through empty joins, aggregates and CTEs", () => {
  const columns = describeQuery(`
    WITH p AS (SELECT area AS id, price FROM prices)
    SELECT p.id, sum(p.price) AS total, avg(p.price) AS mean, max(a.residents) AS residents,
           sum(a.residents) AS population, count(*) AS n
    FROM p JOIN areas a ON p.id = a.id GROUP BY p.id`);
  expect(columns).toEqual([
    ["id", "VARCHAR"], ["total", "DECIMAL(38,2)"], ["mean", "DOUBLE"],
    ["residents", "BIGINT"], ["population", "HUGEINT"], ["n", "BIGINT"],
  ]);
});

it("combines decimal literals and projected columns across branches", () => {
  expect(describeQuery("SELECT 1.00 AS amount UNION ALL SELECT price FROM prices")).toEqual([["amount", "DECIMAL(12,2)"]]);
  expect(describeQuery("SELECT a.*, CASE WHEN year > 2020 THEN price ELSE NULL END AS value FROM areas a JOIN prices p ON a.id = p.area"))
    .toEqual([["id", "VARCHAR"], ["residents", "BIGINT"], ["value", "DECIMAL(12,2)"]]);
});

it("isolates schemas when connections share the same row array", () => {
  const rows = [{ id: 1 }];
  const first = typed(rows, { id: "INTEGER" });
  const second = typed(rows, { id: "BIGINT" });
  expect(schemaOf(first)).toEqual({ id: "INTEGER" });
  expect(schemaOf(second)).toEqual({ id: "BIGINT" });
});

import { expect, it } from "vitest";
import { modelKeys } from "./model.js";

const model = `
datasets:
  - name: orders
    source: {kind: table, identifier: [shop, orders]}
    fields:
      - {name: city, expression: {sql: '"city_code"'}}
  - name: cities
    source: {kind: table, identifier: [geo, main, cities]}
    fields:
      - {name: code, expression: {sql: id}}
relationships:
  - from: orders
    to: cities
    from_columns: [city]
    to_columns: [code]
    cardinality: ManyToOne
`;

it("reads physical names from a model without assuming a dataset or a column convention", () => {
  const ref = { column: "city_code", dependency: "geo", table: "main.cities", key: "id" };
  expect(modelKeys(model, "shop.orders")).toEqual([ref]);
  expect(modelKeys(model, "main.cities")).toEqual([]);
  expect(modelKeys(model.replace("geo, ", "").replace("ManyToOne", "OneToOne"), "shop.orders"))
    .toEqual([{ ...ref, dependency: undefined }]);
});

it("ignores unsupported or ambiguous relationships and untrusted expressions", () => {
  for (const input of [
    model.replace('"city_code"', "lower(city_code)"),
    model.replace("ManyToOne", "ManyToMany"),
    model.replace("[city]", "[city, year]"),
    model.replace("name: cities", "name: orders"),
    model + model.slice(model.indexOf("  - from:")),
    model + "extra: [&x a, *x]",
    model + "datasets: []",
    "[",
  ]) expect(modelKeys(input, "shop.orders")).toEqual([]);
});

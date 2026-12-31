import { expect, it } from "vitest";
import { icebergType } from "./schema.js";

it("translates supported Iceberg types and reports unsupported columns", () => {
  expect(["string", "int", "long", "timestamp", "decimal(18, 2)"].map(icebergType))
    .toEqual(["VARCHAR", "INTEGER", "BIGINT", "TIMESTAMP", "DECIMAL(18,2)"]);
  expect(() => icebergType("decimal(39, 0)")).toThrow("Unsupported Iceberg type");
  expect(() => icebergType("map")).toThrow("Unsupported Iceberg type");
});

import { describe, expect, it } from "vitest";
import { argParams, argValues, declaredValue, tableStatements } from "./compute.js";
import { circle } from "../mosaic-map/map.js";
import { readersOf } from "./theme.js";

describe("compute", () => {
  it("writes the rows as a table, with no rows as an empty one", () => {
    const cols = { cx: "BIGINT", name: "VARCHAR" };
    expect(tableStatements("reach", cols, [])).toEqual(['CREATE OR REPLACE TABLE "reach" ("cx" BIGINT, "name" VARCHAR)']);
    expect(tableStatements("reach", cols, [{ cx: 1, name: "a'b" }, { cx: 2, name: null }])[1]).toBe(`INSERT INTO "reach" VALUES (1, 'a''b'), (2, NULL)`);
    expect(tableStatements("reach", cols, Array.from({ length: 12000 }, (_, i) => ({ cx: i, name: "x" })))).toHaveLength(4);
  });

  it("reads the args from Params", () => {
    const args = { latitude: "$latitude", longitude: "$longitude", mode: "walk" };
    expect(argParams(args)).toEqual(["latitude", "longitude"]);
    expect(argValues(args, (p) => ({ latitude: 35.6, longitude: 139.7 })[p])).toEqual({ latitude: 35.6, longitude: 139.7, mode: "walk" });
    expect(declaredValue({ a: 1, b: { value: [1, 2] } }, "b")).toEqual([1, 2]);
  });

  it("finds the data that read a table, through other data", () => {
    const data = {
      reach: { type: "compute", fn: "isochrone" },
      pop: { type: "table", query: "SELECT * FROM census WHERE cell IN (SELECT key FROM reach)" },
      total: { type: "table", query: "SELECT sum(n) FROM pop" },
      other: { type: "table", query: "SELECT * FROM reaches" },
    };
    expect(readersOf(data, "reach")).toEqual(["pop", "total"]);
  });

  it("draws a closed circle", () => {
    const ring = circle(35.6, 139.7, 1000);
    expect(ring).toHaveLength(65);
    expect(ring[0][0]).toBeCloseTo(ring[64][0], 9);
    expect(ring[16][1] - 35.6).toBeCloseTo(1000 / 111_320, 6);
  });
});

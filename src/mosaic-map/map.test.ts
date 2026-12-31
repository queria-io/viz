import { Param } from "@uwdata/mosaic-core";
import { describe, expect, it, test } from "vitest";
import { type MapMark, rowsTable, defaultBasemap, shapeOf } from "./map.js";
import { writeParams } from "../mosaic/channel.js";

describe("rowsTable", () => {
  test("reads rows like a query's result", () => {
    const t = rowsTable([{ a: 1, b: "x" }, { a: 2 }]);
    expect(t.numRows).toBe(2);
    expect(Array.from(t.getChild("a")?.toArray() ?? [])).toEqual([1, 2]);
    expect(t.getChild("b")?.at(1)).toBeUndefined();
    expect(t.toArray()).toEqual([{ a: 1, b: "x" }, { a: 2 }]);
  });
});

it("puts colored areas on the minimal base map, and points on the standard one", () => {
  const mark = (name: string) => ({ mark: name, data: { from: "t" } }) as unknown as MapMark;
  const [area, dot, geo] = ["area", "dot", "geo"].map(mark);
  expect([[area], [area, dot], [{ ...geo, fill: "population" } as MapMark]].map(defaultBasemap)).toEqual(["minimal", "minimal", "minimal"]);
  expect([[dot], [geo], []].map(defaultBasemap)).toEqual(["standard", "standard", "standard"]);
});

it("outlines a geometry given as text or an object, and nothing without one", () => {
  const point = { type: "Point", coordinates: [139, 35] };
  expect([JSON.stringify(point), point].map((g) => shapeOf(g).features[0]?.geometry)).toEqual([point, point]);
  expect(shapeOf(null).features).toEqual([]);
});

it.each([
  [new Date("2026-01-02"), "d >= '2026-01-02T00:00:00.000Z'"],
  [Number.NaN, "d >= NULL"],
  [Number.POSITIVE_INFINITY, "d >= NULL"],
  [2026, "d >= 2026"],
  ["a'b", "d >= 'a''b'"],
])("writes the Param %s as SQL that DuckDB reads", (value, sql) => {
  expect(writeParams("d >= $since", new Map([["since", Param.value<unknown>(value)]]), new Set(), () => undefined)).toBe(sql);
});

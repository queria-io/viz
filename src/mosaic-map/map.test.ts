import { describe, expect, it, test } from "vitest";
import { type MapMark, rowsTable, defaultBasemap } from "./map.js";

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

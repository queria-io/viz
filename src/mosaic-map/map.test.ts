import { describe, expect, it, test } from "vitest";
import { type MapMark, rowsTable, showsStations } from "./map.js";

describe("rowsTable", () => {
  test("reads rows like a query's result", () => {
    const t = rowsTable([{ a: 1, b: "x" }, { a: 2 }]);
    expect(t.numRows).toBe(2);
    expect(Array.from(t.getChild("a")?.toArray() ?? [])).toEqual([1, 2]);
    expect(t.getChild("b")?.at(1)).toBeUndefined();
    expect(t.toArray()).toEqual([{ a: 1, b: "x" }, { a: 2 }]);
  });
});

it("hides the stations of the base map over colored areas, unless the map has points or the spec says", () => {
  const mark = (name: string) => ({ mark: name, data: { from: "t" } }) as unknown as MapMark;
  const [area, dot, geo] = ["area", "dot", "geo"].map(mark);
  expect(showsStations({ entries: [area] })).toBe(false);
  expect(showsStations({ entries: [area, dot] })).toBe(true);
  expect(showsStations({ entries: [geo] })).toBe(true);
  expect(showsStations({ entries: [{ ...geo, fill: "population" } as MapMark] })).toBe(false);
  expect(showsStations({ entries: [area], stations: true })).toBe(true);
  expect(showsStations({ entries: [dot], stations: false })).toBe(false);
});

import { expect, it } from "vitest";
import { isSeries, stepOf, withRoom, type Box } from "./thin.js";

const box = (center: number, width: number, top = 0): Box => ({ left: center - width / 2, right: center + width / 2, top, bottom: top + 12 });

it("keeps every label of a series that has room, and every n-th up to the last when it has not", () => {
  const years = (width: number) => [0, 20, 40, 60, 80].map((x) => box(x, width));
  expect(isSeries(years(10))).toBe(true);
  expect(stepOf(years(10))).toBe(1);
  expect(stepOf(years(30))).toBe(2);
  expect(stepOf(years(70))).toBe(4);
});

it("does not take labels at uneven distances, or under each other, for a series", () => {
  expect(isSeries([box(0, 10), box(20, 10), box(70, 10)])).toBe(false);
  expect(isSeries([box(0, 10), box(0, 10, 20), box(0, 10, 40)])).toBe(false);
});

it("leaves out labels over a later one and labels wider than their bar", () => {
  expect(withRoom([box(0, 30), box(20, 30), box(60, 30)], [])).toEqual([1, 2]);
  expect(withRoom([box(0, 30), box(60, 30)], [{ left: -10, right: 10, top: -5, bottom: 20 }])).toEqual([1]);
  expect(withRoom([box(0, 30), box(0, 30, 40)], [])).toEqual([0, 1]);
});

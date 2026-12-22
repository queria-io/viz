// @vitest-environment jsdom
import { expect, it } from "vitest";
import { placeTooltip, tooltipBody, tooltipLines } from "./tooltip.js";

const cells = (text: string) => [...tooltipBody(tooltipLines(text), "dark").children].map((c) => c.textContent);

it("puts the name and the value of a line apart, with the unit after the value", () => {
  expect(cells("神南1丁目\n人口（人）: 713\nShare (%): 8.6\nmemo: a: b")).toEqual(["神南1丁目", "人口", "713 人", "Share", "8.6%", "memo", "a: b"]);
});

it("keeps a name that ends with something other than a unit", () => {
  expect(cells("推計（参考）: 5")).toEqual(["推計（参考）", "5"]);
});

it("sets the text of the data as text", () => {
  expect(tooltipBody(["<b>x</b>"], "light").querySelector("b")).toBeNull();
});

it("stands above the point, and moves to a side where it covers less of what is written", () => {
  const room = { left: 0, top: 0, width: 400, height: 400 };
  const at = (written: Parameters<typeof placeTooltip>[3], y = 200) => placeTooltip({ x: 200, y }, { width: 100, height: 60 }, room, written).side;
  const above = { left: 190, top: 140, width: 20, height: 20 };
  expect([at([]), at([above]), at([above, { left: 220, top: 140, width: 40, height: 20 }]), at([], 20)]).toEqual(["above", "above-right", "above-left", "right"]);
});

it("stays on its side while the pointer moves, until that side would cover a number", () => {
  const room = { left: 0, top: 0, width: 400, height: 400 };
  const from = (written: Parameters<typeof placeTooltip>[3]) => placeTooltip({ x: 200, y: 200 }, { width: 100, height: 60 }, room, written, { last: "right" }).side;
  expect([from([]), from([{ left: 230, top: 190, width: 10, height: 10 }]), from([{ left: 230, top: 180, width: 40, height: 20 }])]).toEqual(["right", "right", "above-left"]);
});

// @vitest-environment jsdom
import { expect, it } from "vitest";
import { tooltipBody, tooltipLines } from "./tooltip.js";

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

// @vitest-environment jsdom
import { expect, it } from "vitest";
import { clauseInterval, clausePoints, Selection } from "@uwdata/mosaic-core";
import { followedIn, selectedLine } from "./selected.js";

const settle = () => new Promise((done) => setTimeout(done, 0));

it("names what is selected once, and lets it go", async () => {
  const [town, year] = [Selection.single(), Selection.single()];
  const both = Selection.intersect({ include: [town, year] });
  const el = document.createElement("div");
  const line = selectedLine(el);
  expect(el.style.display).toBe("none");
  line.show(true);
  line.follow(new Map([["both", both], ["town", town], ["year", year]]));
  expect(el.querySelector("button")).toBeNull();
  let reset = 0;
  year.update(clausePoints(["year"], [[2026]], { source: { element: el } as never }));
  town.update(clausePoints(["code"], [["13113"]], { source: { describe: () => "Shibuya", reset: () => void reset++ } as never }));
  await settle();
  const chips = [...el.querySelectorAll("button")];
  expect(chips.map((c) => c.textContent)).toEqual(["Shibuya×"]);
  chips[0].click();
  await settle();
  expect(el.querySelector("button")).toBeNull();
  expect(reset).toBeGreaterThan(0);
  expect([town.clauses.length, both.clauses.length]).toEqual([0, 1]);
});

it("writes a range with its ends", async () => {
  const span = Selection.single();
  const el = document.createElement("div");
  const line = selectedLine(el);
  line.follow(new Map([["span", span]]));
  span.update(clauseInterval("year", [2015, 2020.456], { source: {} }));
  await settle();
  expect(el.querySelector("button")?.textContent).toBe("2015 – 2020×");
});

it("knows which selections filter a figure of the document", () => {
  const map = { map: [{ mark: "dot", data: { from: "p" } }, { select: "toggle", as: "$point" }, { select: "highlight", by: "$point" }] };
  expect([...followedIn([map], { point: { select: "single" } })]).toEqual([]);
  const params = { point: { select: "single" }, both: { select: "intersect", include: ["$point"] } };
  expect([...followedIn([map, { hconcat: [{ input: "kpi", from: "p", filterBy: "$both" }] }], params)]).toEqual(["both", "point"]);
});

it("labels selected points by parameter and field without changing the selection", async () => {
  const region = Selection.single();
  const other = Selection.single();
  const el = document.createElement("div");
  const line = selectedLine(el, { selectionLabels: { region: { code: { "01": "北海道", "13": "東京都" } } } });
  line.follow(new Map([["region", region], ["other", other]]));
  const points = [["01", "13"], ["13", "01"], ["99", "00"]];
  region.update(clausePoints(["code", "year"], points, { source: {} }));
  other.update(clausePoints(["code"], [["13"]], { source: {} }));
  await settle();
  const [chip, second] = [...el.querySelectorAll("button")];
  expect(chip.getAttribute("aria-label")).toBe("Clear 北海道 13, 東京都 01, 99 00");
  expect(second.textContent).toBe("13×");
  expect(region.clauses[0].value).toEqual(points);
  chip.click();
  await settle();
  expect(region.clauses).toHaveLength(0);
  expect(other.clauses).toHaveLength(1);
});

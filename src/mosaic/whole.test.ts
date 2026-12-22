import { clausePoint, Selection } from "@uwdata/mosaic-core";
import { expect, it } from "vitest";
import type { DocBlock } from "./doc.js";
import { pairWholes, wholesOf, wholeState } from "./whole.js";

const block = (id: string, spec: Record<string, unknown>): DocBlock => ({ id, type: "spec", spec });
const bar = (filterBy?: string, more: object = {}) => ({ mark: "barX", data: { from: "pop", ...(filterBy && { filterBy }) }, x: "n", y: "age", ...more });
const clicked = block("a", { plot: [bar("$year"), { select: "toggleY", as: "$area" }] });
const params = { year: { select: "single" }, area: { select: "single" }, now: { select: "intersect", include: ["$year", "$area"] } };

it("puts the whole, without the clicks but with the other filters, behind a bar that a click filters", () => {
  const { params: made, behind } = wholesOf([clicked], new Map(), params);
  expect(made).toMatchObject({ ...params, now_whole: { select: "intersect", include: ["$year"] } });
  const spec = { plot: [bar("$now", { title: "t", fill: "#3460fb" }), { mark: "text", data: { from: "pop", filterBy: "$now" } }] };
  const { plot } = behind(spec) as { plot: Record<string, unknown>[] };
  expect(plot).toEqual([{ mark: "barX", data: { from: "pop", filterBy: "$now_whole" }, x: "n", y: "age", fill: "#3460fb", opacity: 0.25, tip: false }, ...spec.plot]);
});

it("does the same for the shapes of a map, inside a row of views", () => {
  const map = [{ mark: "geo", data: { from: "town", filterBy: "$area" }, geometry: "g", opacity: 0.8 }];
  expect(wholesOf([clicked], new Map(), params).behind({ hconcat: [{ input: "queriaMap", entries: map }] })).toMatchObject({ hconcat: [{ entries: [{ mark: "geo", data: { filterBy: "$area_whole" }, opacity: 0.2, legend: false }, map[0]] }] });
});

it("leaves lines, shares of 100% and marks that no click filters as they are", () => {
  const { behind } = wholesOf([clicked], new Map(), params);
  const spec = { plot: [bar(), bar("$year"), bar("$now", { offset: "normalize" }), { mark: "lineY", data: { from: "pop", filterBy: "$now" } }] };
  expect(behind(spec)).toEqual(spec);
});

it("shows the whole only while a click filters the part", () => {
  const [year, area] = [Selection.single(), Selection.single()];
  const [now, whole] = [Selection.intersect({ include: [year, area] }), Selection.intersect({ include: [year] })];
  pairWholes(new Map([["now", now], ["now_whole", whole]]));
  const [front, back] = [{ filterBy: now }, { filterBy: whole }];
  const state = () => wholeState(back, [back, front])?.filtered;
  expect([state(), wholeState(front, [back, front])]).toEqual([false, null]);
  year.update(clausePoint("year", 2026, { source: {} as never }));
  expect(state()).toBe(false);
  area.update(clausePoint("area", "a", { source: {} as never }));
  expect(state()).toBe(true);
});

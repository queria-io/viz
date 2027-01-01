// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { clauseInterval, clauseIntervals, clausePoint, clausePoints, isSelection } from "@uwdata/mosaic-core";
import { renderDoc, type Doc } from "../viewer.js";

const doc: Doc = {
  version: 3,
  params: { city: { select: "single" }, area: { select: "intersect" }, year: 2020 },
  blocks: [{ type: "spec", id: "dots", spec: { plot: [{ mark: "dot", data: [{ x: 1 }], x: "x" }] } }],
};
const open = (source = doc) => renderDoc(document.createElement("div"), source);

it("reopens a snapshot, retaining paired keys and leading zeros, and restores it in place", async () => {
  const view = await open();
  const notify = vi.fn();
  const stop = view.subscribe(notify);
  await view.select("city", { code: "13" });
  await view.select("city", { code: ["01", "02"], district: [1, 2] });
  await view.setParam("year", 2025);
  expect(notify.mock.calls).toEqual([["city"], ["city"], ["year"]]);
  const saved = JSON.parse(JSON.stringify(view.snapshot()));
  expect(saved.params.city.value).toEqual({ code: ["01", "02"], district: [1, 2] });
  expect(saved.params.year).toBe(2025);
  expect(doc.params?.year).toBe(2020);
  stop();
  await view.clear();
  expect(view.snapshot().params?.city).toEqual({ select: "single" });
  expect(notify).toHaveBeenCalledTimes(3);
  const copy = await open(saved);
  await copy.settled();
  expect(copy.snapshot()).toEqual(saved);
  await copy.clear("city");
  await copy.setParam("year", 1990);
  await copy.restore(saved);
  expect(copy.snapshot()).toEqual(saved);
  copy.finalize();
  view.finalize();
});

it("observes Mosaic input and stops pending notifications on finalize", async () => {
  const view = await open();
  const listener = vi.fn();
  view.subscribe(listener);
  await view.settled();
  const p = view.params.get("city");
  if (!p || !isSelection(p)) throw Error("missing city");
  p.update(clausePoint("id", "07", { source: {} }));
  await view.settled();
  expect(view.snapshot().params?.city).toEqual({ select: "single", value: { id: ["07"] } });
  expect(listener).toHaveBeenCalledTimes(1);
  p.reset();
  view.finalize();
  await new Promise(done => setTimeout(done, 40));
  expect(listener).toHaveBeenCalledTimes(1);
  await expect(view.clear()).rejects.toThrow(/finalized/);
});

it("rejects invalid input before changing values and never silently drops a clause", async () => {
  const view = await open();
  await view.select("city", { code: "13" });
  const saved = view.snapshot();
  await expect(view.select("year", { id: 1 })).rejects.toThrow();
  await expect(view.select("missing", { id: 1 })).rejects.toThrow();
  await expect(view.select("city", { id: [1, 2], name: ["a"] })).rejects.toThrow();
  await expect(view.select("city", { id: [] })).rejects.toThrow();
  await expect(view.restore({ params: { ...doc.params, year: NaN } })).rejects.toThrow();
  expect(view.snapshot()).toEqual(saved);
  const a = view.params.get("area");
  if (!a || !isSelection(a)) throw Error("missing area");
  a.update(clausePoints(["x"], [[1]], { source: {} }));
  a.update(clausePoints(["y"], [[2]], { source: {} }));
  await view.settled();
  const multiple = JSON.parse(JSON.stringify(view.snapshot()));
  await view.clear();
  await view.restore(multiple);
  expect(a.clauses.map(c => c.value)).toEqual([[[1]], [[2]]]);
  expect(view.snapshot()).toEqual(multiple);
  await view.clear();
  expect(view.snapshot().params).toEqual(doc.params);
  view.finalize();
});

it("replaces intersect values without delivering an intermediate empty selection", async () => {
  const view = await open();
  const listener = vi.fn();
  view.subscribe(listener);
  await view.select("area", { region: "east" });
  await view.select("area", { region: "west" });
  expect(view.snapshot().params?.area).toEqual({ select: "intersect", value: { region: ["west"] } });
  expect(listener).toHaveBeenCalledTimes(2);
  view.finalize();
});

it.each(["union", "intersect", "crossfilter"])("reopens %s points, date and XY intervals in a new document", async select => {
  const view = await open({ ...doc, params: { area: { select } } });
  await view.settled();
  const area = view.params.get("area");
  if (!area || !isSelection(area)) throw Error("missing area");
  const dates: [Date, Date] = [new Date("2020-01-01"), new Date("2021-02-03")];
  area.update(clauseIntervals(["x", "y"], [[1.05, 4.8], [-2, 0]], { source: {} }));
  area.update(clauseInterval("day", dates, { source: {} }));
  area.update(clausePoints(["code", "ward"], [["01", 1], ["13", 2]], { source: {} }));
  await view.settled();
  const saved = JSON.parse(JSON.stringify(view.snapshot()));
  view.finalize();
  const copy = await open(saved);
  try {
    await copy.settled();
    const restored = copy.params.get("area");
    if (!restored || !isSelection(restored)) throw Error("missing area");
    expect(restored.clauses.map(c => c.value)).toEqual([[[1.05, 4.8], [-2, 0]], dates, [["01", 1], ["13", 2]]]);
    expect(copy.snapshot()).toEqual(saved);
    await copy.clear();
    expect(copy.snapshot().params).toEqual({ area: { select } });
  } finally {
    copy.finalize();
  }
});

it("validates all clauses before changing a selection", async () => {
  const view = await open();
  try {
    await view.select("city", { id: 7 });
    const before = view.snapshot();
    const interval = { type: "interval", fields: ["yr"], value: [2020, 2025] };
    for (const patch of [
      { value: [2020] }, { value: [4, 2] }, { value: [0, Infinity] }, { value: [null, 5] },
      { source: 0 }, { type: "unknown" }, { fields: [] }, { fields: ["x", "y"] },
    ]) {
      await expect(view.restore({ params: { ...doc.params, area: {
        select: "intersect", clauses: [interval, { ...interval, ...patch }],
      } } })).rejects.toThrow();
      expect(view.snapshot()).toEqual(before);
    }
  } finally {
    view.finalize();
  }
});

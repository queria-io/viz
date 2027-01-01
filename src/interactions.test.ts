// @vitest-environment jsdom
import { clauseInterval, clausePoint, isSelection, type Connector } from "@uwdata/mosaic-core";
import { tableFromArrays, tableToIPC } from "@uwdata/flechette";
import { expect, it, vi } from "vitest";
import { relations, selections, state } from "./interactions.js";
import { renderSpec, type Spec } from "./spec.js";

const spec: Spec = {
  params: { city: { select: "single" }, year: 2020, both: { select: "intersect", include: ["$city"] } },
  plot: [{ mark: "dot", data: [{ x: 1 }], x: "x" }],
};
const open = () => renderSpec(document.createElement("div"), spec);

it("round trips points, scalar params and clicks without a document or connector", async () => {
  const view = await open();
  const api = selections(view);
  const listener = vi.fn();
  const off = api.subscribe(listener);
  await api.select("city", { code: ["01", "02"], ward: [1, 2] });
  await api.setParam("year", 2025);
  const saved = JSON.parse(JSON.stringify(state(view).snapshot()));
  expect(saved.params.city.value).toEqual({ code: ["01", "02"], ward: [1, 2] });
  expect(saved.params.year).toBe(2025);
  expect(listener.mock.calls).toEqual([["city"], ["year"]]);
  off();
  await api.clear();
  expect(listener).toHaveBeenCalledTimes(2);
  view.finalize();
  await expect(api.clear()).rejects.toThrow(/finalized/);
  const other = await open();
  try {
    const current = state(other);
    await current.restore(saved);
    expect(current.snapshot()).toEqual(saved);
    await expect(current.restore({ params: { city: { select: "single" }, year: [] } })).rejects.toThrow();
    expect(current.snapshot()).toEqual(saved);
    const city = other.params.get("city");
    const both = other.params.get("both");
    if (!city || !isSelection(city) || !both || !isSelection(both)) throw Error("Expected selections");
    city.update(clausePoint("code", "13", { source: {} }));
    await other.settled();
    expect(current.snapshot().params.city).toEqual({ select: "single", value: { code: ["13"] } });
    expect(both.clauses.filter(c => c.predicate)).toHaveLength(1);
    city.update(clauseInterval("amount", [1, 3], { source: {} }));
    await other.settled();
    const interval = JSON.parse(JSON.stringify(current.snapshot()));
    await selections(other).clear();
    await current.restore(interval);
    expect(current.snapshot()).toEqual(interval);
    expect(city.value).toEqual([1, 3]);
  } finally {
    other.finalize();
  }
});

it("translates filters from multiple tables before combining them, without exposing derived state", async () => {
  const sql: string[] = [];
  const connector = { async query(req: { sql: string; type: string }) {
    sql.push(req.sql);
    if (req.type !== "exec") return tableToIPC(tableFromArrays(/^DESC/i.test(req.sql) ? { column_name: ["x", "y"], column_type: ["DOUBLE", "DOUBLE"], null: ["YES", "YES"] } : { x: [1], y: [2] }), {});
  } } as unknown as Connector;
  const input: Spec = {
    params: {
      area: { select: "single" }, period: { select: "single" },
      both: { select: "intersect", include: ["$area", "$period"] }, viz_link_0: 10,
    },
    plot: [{ mark: "dot", data: { from: "population", filterBy: "$both" }, x: "x", y: "y" }],
  };
  const links = relations([
    { from: "prices", to: "regions", on: { code: "id" } },
    { from: "population", to: "regions", on: { pref: "id" } },
    { from: "population", to: "calendar", on: { yr: "year" } },
  ], { area: "prices", period: "calendar" });
  const view = await renderSpec(document.createElement("div"), input, {
    connector, extensions: [links], preagg: { enabled: false },
  });
  try {
    const api = selections(view);
    await view.settled();
    await api.select("area", { code: "01" });
    await api.select("period", { year: 2025 });
    expect(sql.at(-1)).toMatch(/"pref".*'01'/);
    expect(sql.at(-1)).toMatch(/"yr".*2025/);
    const saved = state(view).snapshot();
    expect(Object.keys(saved.params)).toEqual(Object.keys(input.params!));
    expect(saved.params.viz_link_0).toBe(10);
    expect(input.plot[0]).toMatchObject({ data: { filterBy: "$both" } });
    await api.clear("area");
    expect(sql.at(-1)).not.toContain("pref");
    await state(view).restore(saved);
    expect(state(view).snapshot()).toEqual(saved);
  } finally {
    view.finalize();
  }
});

it("validates relations before drawing", async () => {
  const edge = { from: "a", to: "b", on: "id" };
  expect(() => relations([edge, { ...edge, from: "b", to: "a" }])).toThrow(/loop/);
  await expect(renderSpec(document.createElement("div"), spec, {
    extensions: [relations([edge], { typo: "b" })],
  })).rejects.toThrow(/origin/);
});

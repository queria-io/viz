// @vitest-environment jsdom
import { clauseInterval, clausePoint, clausePoints, Selection, type Connector } from "@uwdata/mosaic-core";
import { afterEach, expect, it, vi } from "vitest";
import { type Doc, renderDoc } from "./doc.js";
import { clauseThrough, declaredThrough, edgesOf, followThrough, type Relation, throughTo, withThrough } from "./relations.js";

const data = Object.fromEntries(["prefs", "cities", "prices", "ages"].map((n) => [n, { type: "table" as const, query: `SELECT * FROM src.${n}` }]));
const relations: Relation[] = [
  { from: "cities", to: "prefs", on: { prefecture_code: "code" } },
  { from: "prices", to: "cities", on: "city_code" },
  { from: "ages", to: "cities", on: { local_government_code: "city_code" } },
];
const edges = edgesOf(relations, data);
const source = { reset: () => undefined };
const sqlOf = (clause: Parameters<typeof clauseThrough>[1], from: string, to: string): string | null => {
  const c = clauseThrough(edges, clause, from, to);
  return c && String(c.predicate);
};

it("filters the rows below by the rows above they belong to", () => {
  const size = clausePoint("size", "large", { source });
  expect(sqlOf(size, "cities", "prices")).toBe(`("city_code" IN (SELECT "city_code" FROM "cities" WHERE ("size" IN ('large'))))`);
  expect(sqlOf(size, "cities", "ages")).toBe(`("local_government_code" IN (SELECT "city_code" FROM "cities" WHERE ("size" IN ('large'))))`);
  expect(sqlOf(clauseInterval("area", [1, 2], { source }), "prefs", "prices")).toBe(
    `("city_code" IN (SELECT "city_code" FROM "cities" WHERE ("prefecture_code" IN (SELECT "code" FROM "prefs" WHERE ("area" BETWEEN 1 AND 2)))))`,
  );
});

it("writes a value of the key with the column of the data itself", () => {
  expect(sqlOf(clausePoint("city_code", "08220", { source }), "cities", "ages")).toBe(`("local_government_code" IN ('08220'))`);
  expect(throughTo(edges, { source: "s", from: "prefs", columns: ["code"], to: "cities" })?.reads).toEqual([]);
  expect(throughTo(edges, { source: "s", from: "prefs", columns: ["code"], to: "prices" })?.reads).toEqual(["cities"]);
});

it("passes a key from one data to another, and nothing else", () => {
  expect(sqlOf(clausePoints(["city_code"], [["08220"]], { source }), "prices", "ages")).toBe(`("local_government_code" IN ('08220'))`);
  expect(sqlOf(clausePoint("city_code", "08220", { source }), "prices", "cities")).toBe(`("city_code" IN ('08220'))`);
  expect(sqlOf(clausePoint("use", "house", { source }), "prices", "ages")).toBeNull();
  expect(sqlOf(clausePoint("use", "house", { source }), "prices", "cities")).toBeNull();
});

it("joins by more than one column", () => {
  const two = edgesOf([{ from: "ages", to: "cities", on: { local_government_code: "city_code", year: "year" } }], data);
  const c = clauseThrough(two, clausePoint("size", "large", { source }), "cities", "ages");
  expect(String(c?.predicate)).toBe(`(("local_government_code", "year") IN (SELECT "city_code", "year" FROM "cities" WHERE ("size" IN ('large'))))`);
});

it("keeps the fields as the nodes of the predicate, which Mosaic replaces to aggregate beforehand", () => {
  const c = clauseThrough(edges, clausePoint("size", "large", { source }), "cities", "prices");
  expect(c?.meta).toEqual({ type: "point" });
  expect((c?.predicate as unknown as { expr: unknown }).expr).toBe(c?.fields[0]);
});

it("says what is wrong with the relations", () => {
  expect(() => edgesOf([{ from: "prices", to: "towns", on: "code" }], data)).toThrow('relations[0]: there is no data named "towns"');
  expect(() => edgesOf([{ from: "prices", to: "cities" }], data)).toThrow('relations[0] needs "on"');
  expect(() => edgesOf([...relations, { from: "prefs", to: "prices", on: "code" }], data)).toThrow("loop");
  expect(() => edgesOf([...relations, { from: "prices", to: "prefs", on: "code" }], data)).toThrow('from "prices" to "prefs" in more than one way');
});

it("keeps the Selections in step", async () => {
  const [inner, outer] = [Selection.crossfilter(), Selection.crossfilter()];
  followThrough(new Map([["s", inner], ["s_to_ages", outer]]), edges, [{ name: "s_to_ages", source: "s", from: "prices", to: "ages", reads: [] }]);
  const other = { reset: () => undefined };
  inner.update(clausePoint("city_code", "08220", { source }));
  inner.update(clausePoint("use", "house", { source: other }));
  await new Promise((done) => setTimeout(done));
  // Mosaic keeps the columns to aggregate by for each source, and they are not the same ones here.
  expect(outer.clauses[0].source).not.toBe(source);
  expect(String(outer.predicate())).toBe(`("local_government_code" IN ('08220'))`);
  inner.reset();
  await new Promise((done) => setTimeout(done));
  expect(outer.clauses).toHaveLength(0);
});

it("filters other data by a Selection of the document that an input makes on one data", () => {
  const menu = { input: "menu", from: "cities", column: "size", as: "$size" };
  const through = declaredThrough(edges, [menu], { size: { select: "single" }, n: { value: 1 } });
  expect(through.map((t) => t.to)).toEqual(["prices", "ages"]);
  const view = (from: string) => ({ plot: [{ mark: "barX", data: { from, filterBy: "$size" }, y: "use" }] });
  expect(withThrough(view("prices"), through)).toMatchObject({ plot: [{ data: { filterBy: "$size_to_prices" } }] });
  expect(withThrough(view("cities"), through)).toEqual(view("cities"));
  // Set on two data, its clauses can be of either: it stays as it is written.
  expect(declaredThrough(edges, [menu, { ...menu, from: "prices" }], { size: { select: "single" } })).toEqual([]);
});

const drawn: { finalize: () => void }[] = [];
afterEach(() => drawn.splice(0).forEach((d) => d.finalize()));

it.each([false, true])("filters linked views and clears a chip (preaggregate=%s)", async (preaggregate) => {
  const { tableToIPC, tableFromArrays } = await import("@uwdata/flechette");
  const asked: string[] = [];
  const connector = {
    query: async ({ type, sql }: { type: string; sql: string }) => {
      asked.push(sql);
      if (type === "exec") return undefined;
      const described = { column_name: ["size"], column_type: ["VARCHAR"], null: ["YES"] };
      return tableToIPC(tableFromArrays(/^DESC/i.test(sql) ? described : { value: [1], x: [1], y: ["large"], size: ["large"] }), {});
    },
  } as unknown as Connector;
  const doc: Doc = {
    data,
    relations,
    blocks: [
      { id: "size", type: "spec", spec: { plot: [{ mark: "barX", data: { from: "cities" }, x: { count: null }, y: "size" }] } },
      { id: "use", type: "spec", spec: { plot: [{ mark: "barX", data: { from: "prices" }, x: { count: null }, y: "size" }] } },
      { id: "list", type: "spec", spec: { input: "kpi", from: "prices", value: { count: null } } },
      { id: "people", type: "spec", spec: { input: "kpi", from: "ages", value: { sum: "n" } } },
    ],
  };
  const el = document.createElement("div");
  const view = await renderDoc(el, doc, { connector, preaggregate });
  drawn.push(view);
  await view.settled();
  expect(asked.some((q) => q.includes("viz_sum_n"))).toBe(preaggregate);
  // Nothing is filtered before a click.
  expect(asked.filter((q) => /sum/i.test(q)).join()).not.toMatch(/WHERE/);
  const link = view.params.get("link_cities") as Selection;
  link.update(clausePoints(["size"], [["large"]], { source }));
  await new Promise((done) => setTimeout(done, 50));
  await view.settled();
  expect(asked.findLast((q) => /sum/i.test(q))).toMatch(/cities.*size.*large|preagg/s);
  const chips = [...el.querySelectorAll<HTMLButtonElement>(".queria-selected-chip")];
  expect(chips.map((c) => c.textContent)).toEqual(["large×"]);
  chips[0].click();
  await new Promise((done) => setTimeout(done, 50));
  expect((view.params.get("link_cities_to_ages") as Selection).clauses).toHaveLength(0);
});

it("skips unrelated updates and clears a previously linked source once", async () => {
  const inner = Selection.crossfilter();
  const outer = Selection.crossfilter();
  const update = vi.spyOn(outer, "update");
  followThrough(new Map([["s", inner], ["target", outer]]), edges, [{ name: "target", source: "s", from: "prices", to: "ages", reads: [] }]);
  const click = async (field: string) => {
    inner.update(clausePoint(field, "08220", { source }));
    await new Promise((done) => setTimeout(done));
  };
  await click("use");
  expect(update).not.toHaveBeenCalled();
  await click("city_code");
  expect(outer.clauses).toHaveLength(1);
  await click("use");
  expect(outer.clauses).toHaveLength(0);
  inner.reset();
  await new Promise((done) => setTimeout(done));
  expect(update).toHaveBeenCalledTimes(2);
});

it("keeps weighted bar averages grouped by their axis", async () => {
  const { tableToIPC, tableFromArrays } = await import("@uwdata/flechette");
  const asked: string[] = [];
  const connector = {
    query: async ({ type, sql }: { type: string; sql: string }) => {
      asked.push(sql);
      if (type === "exec") return undefined;
      const described = { column_name: ["city"], column_type: ["VARCHAR"], null: ["YES"] };
      return tableToIPC(tableFromArrays(/^DESC/i.test(sql) ? described : { x: ["A"], y: [3] }), {});
    },
  } as unknown as Connector;
  const view = await renderDoc(document.createElement("div"), {
    data: { prices: { type: "table", query: "SELECT * FROM raw" } },
    blocks: [{ type: "spec", id: "bar", spec: { plot: [{ mark: "barY", data: { from: "prices" }, x: "city", y: { avg: "n" } }] } }],
  }, { connector, preaggregate: true });
  drawn.push(view);
  await view.settled();
  expect(asked.join("\n")).toMatch(/nullif.*GROUP BY/i);
});

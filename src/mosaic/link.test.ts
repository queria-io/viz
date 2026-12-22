import { expect, it } from "vitest";
import type { Doc, DocBlock } from "./doc.js";
import { linkDoc } from "./link.js";

const block = (id: string, spec: Record<string, unknown>, more: object = {}): DocBlock => ({ id, type: "spec", spec, ...more });
const bars = (from: string, filterBy?: string) => ({ plot: [{ mark: "barX", data: { from, ...(filterBy && { filterBy }) }, x: { sum: "n" }, y: "area" }] });
const docOf = (...blocks: DocBlock[]): Doc => ({ blocks, params: { year: { select: "single" } } });
const specOf = (doc: Doc, i: number) => doc.blocks.flatMap((b) => (b.type === "spec" ? [b.spec] : []))[i];

it("filters the other views of the same data by a click on the bars", () => {
  const { doc, links } = linkDoc(docOf(block("a", bars("pop", "$year")), block("b", { input: "kpi", from: "pop", filterBy: "$year" }), block("c", bars("other"))));
  expect([...links]).toEqual([["a", { column: "area", axis: "y", as: "link_pop" }]]);
  expect(specOf(doc, 1)).toMatchObject({ filterBy: "$link_pop_year" });
  expect(specOf(doc, 0)).toMatchObject({ plot: [{ data: { filterBy: "$link_pop_year_own" } }] });
  expect(doc.params).toMatchObject({ year: { select: "single" }, link_pop_year: { select: "intersect", include: ["$year", "$link_pop"] }, link_pop_year_own: { select: "crossfilter" } });
  expect(specOf(doc, 2)).toEqual(bars("other"));
});

it("selects a shape of a map by its label", () => {
  const map = { map: [{ mark: "geo", data: { from: "town" }, geometry: "g", label: "name" }] };
  const { doc } = linkDoc(docOf(block("a", map), block("b", { input: "table", from: "town" })));
  expect(specOf(doc, 0)).toMatchObject({ map: [{ mark: "geo" }, { select: "toggle", as: "$link_town", columns: ["name"] }] });
  expect(specOf(doc, 1)).toMatchObject({ filterBy: "$link_town" });
});

it("leaves the document as it is when nothing else reads the data, a block opts out, or a plot has its own interactor", () => {
  const own = { plot: [...bars("pop").plot, { select: "toggleY", as: "$year" }] };
  for (const doc of [docOf(block("a", bars("pop"))), docOf(block("a", bars("pop")), block("b", bars("pop"), { link: false })), docOf(block("a", own), block("b", { input: "table", from: "pop" }))])
    expect(linkDoc(doc).doc).toBe(doc);
});

it("keeps the numbers of a sentence", () => {
  const text: DocBlock = { id: "t", type: "text", markdown: ":value[1]{from=pop sql=\"sum(n)\"}" };
  const doc = docOf(block("a", bars("pop")), block("v", { input: "value", from: "pop" }), text);
  expect(linkDoc(doc).doc).toBe(doc);
});

import { expect, it } from "vitest";
import { clausePoint, clausePoints, Selection } from "@uwdata/mosaic-core";
import { dropReplaced } from "./include.js";

const settle = () => new Promise((done) => setTimeout(done, 0));

it("keeps only the latest clause of a single Selection in the ones that include it", async () => {
  const [area, year] = [Selection.single(), Selection.single()];
  const now = Selection.intersect({ include: [area, year] });
  dropReplaced(new Map([["area", area], ["year", year], ["now", now]]), { area: { select: "single" }, now: { select: "intersect", include: ["$area", "$year"] } });
  const [menu, bar, slider] = [{}, {}, {}];
  const where = async () => (await settle(), now.clauses.map((c) => String(c.predicate)));
  year.update(clausePoint("year", 2026, { source: slider }));
  area.update(clausePoint("area", "a", { source: menu }));
  expect(await where()).toHaveLength(2);
  area.update(clausePoints(["area"], [["b"]], { source: bar }));
  const both = await where();
  expect(both).toHaveLength(2);
  expect(both.join()).toContain("'b'");
  area.update(clausePoint("area", undefined, { source: menu }));
  expect(await where()).toEqual([expect.stringContaining("2026")]);
});

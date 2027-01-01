// @vitest-environment jsdom
import { clauseInterval, clausePoints, Selection } from "@uwdata/mosaic-core";
import { expect, it, vi } from "vitest";
import { prepareClauses, resetSelection, saveClauses } from "./clauses.js";

it("restores brushes by source, including inverted scales, and resets toggle memory", () => {
  const selection = Selection.intersect();
  const root = document.createElement("div");
  root.className = "plot";
  const make = () => ({
    selection, g: {}, brush: { moveSilent: vi.fn() },
    scale: { apply: (v: number) => 100 - v * 10 },
    clause(this: object, value: [number, number]) {
      return clauseInterval("year", value, { source: this });
    },
  });
  const a = make(), b = make();
  const toggle = {
    selection, value: [["Tokyo"]],
    clause(this: object, value: string[][]) {
      return clausePoints(["region"], value, { source: this });
    },
  };
  Object.assign(root, { value: { interactors: [a, b, toggle] } });
  selection.update(b.clause([1, 4]));
  selection.update(a.clause([2, 3]));
  selection.update(toggle.clause(toggle.value));
  const saved = JSON.parse(JSON.stringify(saveClauses(root, selection, [...selection.clauses])));
  resetSelection(root, selection);
  expect(toggle.value).toBeNull();
  prepareClauses(root, selection, saved)();
  expect(toggle.value).toEqual([["Tokyo"]]);
  expect(a.brush.moveSilent).toHaveBeenCalledWith(a.g, [70, 80]);
  expect(b.brush.moveSilent).toHaveBeenCalledWith(b.g, [60, 90]);
  selection.update(a.clause([3, 4]));
  expect(selection.clauses).toHaveLength(3);
  expect(selection.clauses.find(c => c.source === a)?.value).toEqual([3, 4]);
});

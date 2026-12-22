// @vitest-environment jsdom
import { expect, it } from "vitest";
import { clauseInterval, Selection } from "@uwdata/mosaic-core";
import { endsIn, queriaRange } from "./range.js";

const settle = () => new Promise((done) => setTimeout(done, 0));

it("finds the values inside an interval", () => {
  expect(endsIn([2013, 2014, 2015, 2016], [2013.4, 2015.2])).toEqual([1, 2]);
  expect(endsIn([2013, 2014], [2013.2, 2013.8])).toEqual([0, 1]);
  expect(endsIn([2013, 2014], undefined)).toEqual([0, 1]);
});

it("sets the Selection, and follows another view that sets it", async () => {
  const as = Selection.single();
  const el = queriaRange({ connect: (c) => c.queryResult({ toArray: () => [2013, 2014, 2015].map((v) => ({ v })) } as never) }, { from: "t", column: "yr", as });
  const [first, last] = [...el.querySelectorAll("select")];
  first.selectedIndex = 1;
  first.dispatchEvent(new Event("change"));
  await settle();
  expect(as.value).toEqual([2014, 2015]);
  as.update(clauseInterval("yr", [2012.6, 2014.3], { source: {} }));
  await settle();
  expect([first.selectedIndex, last.selectedIndex]).toEqual([0, 1]);
  first.selectedIndex = 0;
  last.selectedIndex = 2;
  last.dispatchEvent(new Event("change"));
  await settle();
  expect(as.value ?? null).toBeNull();
});

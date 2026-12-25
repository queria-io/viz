// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { clausePoint, clausePoints, type Param, Selection } from "@uwdata/mosaic-core";
import { followingMenu } from "./menu.js";

const options = [{ label: "All", value: "" }, "a", "b"];
const menuOf = (as: Selection) => {
  // Mosaic takes a Selection here, though its types name only a Param.
  const el = followingMenu({ connect: () => undefined }, { options, column: "k", as: as as unknown as Param<unknown> });
  return el.querySelector("select") as HTMLSelectElement;
};
const settle = () => new Promise((done) => setTimeout(done, 0));

describe("followingMenu", () => {
  it("shows what another view selects, and the first option once it is cleared", async () => {
    const as = Selection.single();
    const select = menuOf(as);
    const source = {};
    as.update(clausePoints(["k"], [["b"]], { source }));
    await settle();
    expect(select.value).toBe("b");
    as.update(clausePoints(["k"], null, { source }));
    await settle();
    expect(select.selectedIndex).toBe(0);
  });
  it("shows no option for several rows, and the first for another column", async () => {
    const as = Selection.single();
    const select = menuOf(as);
    as.update(clausePoints(["k"], [["a"], ["b"]], { source: {} }));
    await settle();
    expect(select.selectedIndex).toBe(-1);
    as.update(clausePoint("other", "a", { source: {} }));
    await settle();
    expect(select.selectedIndex).toBe(0);
  });
  it("starts from the value the Selection already has, and still sets it", async () => {
    const as = Selection.single();
    as.update(clausePoint("k", "a", { source: {} }));
    const select = menuOf(as);
    expect(select.value).toBe("a");
    select.value = "b";
    select.dispatchEvent(new Event("input"));
    await settle();
    expect(as.value).toBe("b");
    expect(select.value).toBe("b");
  });
  it("names the option for every row in the page's language", () => {
    const labelsIn = (locale?: string) => {
      const clients: { queryResult(rows: unknown[]): { update(): unknown } }[] = [];
      const el = followingMenu({ connect: (c) => clients.push(c as never) }, { from: "shops", column: "k" }, locale);
      clients.forEach((c) => c.queryResult([{ value: "a" }]).update());
      return [...el.querySelectorAll("option")].map((o) => o.innerText);
    };
    expect(labelsIn("ja-JP")).toEqual(["すべて", "a"]);
    expect(labelsIn("en")).toEqual(["All", "a"]);
    expect(labelsIn()).toEqual(["All", "a"]);
  });
});

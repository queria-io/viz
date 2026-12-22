import { describe, expect, it } from "vitest";
import { orderAxes, orderedAxes, orderedValues, orderSql, ordersRows, withOrders } from "./order.js";

const bar = (from: string) => ({ mark: "barX", data: { from }, x: "v", y: "name", sort: { y: "data" } });

describe("orderedAxes", () => {
  it("finds the parts of an axis sorted by the order of the rows", () => {
    expect(orderedAxes({ plot: [bar("top"), bar("bottom"), { legend: "color" }] })).toEqual({
      y: [{ from: "top", column: "name" }, { from: "bottom", column: "name" }],
    });
  });
  it("leaves an axis with a domain, or a mark it cannot read, as it is", () => {
    expect(orderedAxes({ plot: [bar("top")], yDomain: ["a"] })).toEqual({});
    expect(orderedAxes({ plot: [bar("top"), { ...bar("x"), data: { from: "x", filterBy: "$s" } }] })).toEqual({});
    expect(orderedAxes({ plot: [{ ...bar("top"), sort: { y: "-x" } }] })).toEqual({});
    expect(orderedAxes({ plot: [{ ...bar("top"), sort: { y: "data", reverse: true } }, bar("bottom")] })).toEqual({});
    expect(orderedAxes({ plot: [{ ...bar("top"), sort: { y: "data", limit: 10 } }] })).toEqual({});
  });
});

describe("ordersRows", () => {
  it("looks for ORDER BY of the query itself", () => {
    expect(ordersRows("SELECT a FROM t ORDER BY b")).toBe(true);
    expect(ordersRows("SELECT row_number() OVER (ORDER BY b) FROM (SELECT * FROM t ORDER BY a)")).toBe(false);
    expect(ordersRows("SELECT ' order by ' AS a FROM t -- order by a")).toBe(false);
  });
  it("orders bars without a sort by data in order", () => {
    const { sort: _, ...plain } = bar("top");
    expect(orderedAxes({ plot: [plain] }, () => true)).toEqual({ y: [{ from: "top", column: "name" }] });
    expect(orderedAxes({ plot: [plain] }, () => false)).toEqual({});
  });
});

describe("orderedValues", () => {
  it("keeps the first place of each value and leaves out missing ones", () => {
    expect(orderedValues([["東京", "大阪", null], ["大阪", "鳥取", "", undefined]])).toEqual(["東京", "大阪", "鳥取", ""]);
  });
});

describe("withOrders", () => {
  it("gives the domain and takes out the sorts it replaces", () => {
    const m = { ...bar("top"), sort: { y: "data", fx: "x" } };
    expect(withOrders({ plot: [m] }, { y: ["a"] })).toEqual({ yDomain: ["a"], plot: [{ ...bar("top"), sort: { fx: "x" } }] });
  });
});

describe("orderAxes", () => {
  it("reads each part in the order of the marks, inside concatenations too", async () => {
    const rows: Record<string, unknown[]> = { [orderSql({ from: "top", column: "name" })]: ["東京", "大阪"], [orderSql({ from: "bottom", column: "name" })]: ["鳥取"] };
    const spec = await orderAxes({ vconcat: [{ plot: [bar("top"), bar("bottom")] }] }, async (p) => rows[orderSql(p)]);
    expect(spec).toEqual({ vconcat: [{ yDomain: ["東京", "大阪", "鳥取"], plot: [{ mark: "barX", data: { from: "top" }, x: "v", y: "name" }, { mark: "barX", data: { from: "bottom" }, x: "v", y: "name" }] }] });
  });
});

describe("orderedAxes with marks that do not sort", () => {
  it("takes the values of every mark on the axis", () => {
    const { sort: _, ...plain } = bar("bottom");
    expect(orderedAxes({ plot: [bar("top"), plain, { mark: "ruleX", x: 0 }] })?.y).toEqual([{ from: "top", column: "name" }, { from: "bottom", column: "name" }]);
  });
  it("leaves the axis when a mark on it is not a column of a table", () => {
    expect(orderedAxes({ plot: [bar("top"), { mark: "text", data: [{}], y: "name" }] })).toEqual({});
  });
});

describe("orderAxes on a continuous axis", () => {
  it("leaves an axis of numbers as it is", async () => {
    const spec = { plot: [{ mark: "line", data: { from: "a" }, x: "year", y: "v", sort: { x: "data" } }] };
    expect(await orderAxes(spec, async () => [2020, 2021])).toEqual(spec);
  });
});

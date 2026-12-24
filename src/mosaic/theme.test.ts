import { describe, expect, it } from "vitest";
import { formatOf, hashOf, usedData, withLook, jaTicks } from "./theme.js";

describe("formatOf", () => {
  it("writes 万 and 億, and numbers under 10,000 in full", () => {
    const f = formatOf("ja-compact");
    expect([f(13000), f(250000000), f(2020), f("a")]).toEqual(["1.3万", "2.5億", "2020", "a"]);
  });
  it("writes numbers without the sign with abs-", () => {
    const f = formatOf("abs-ja-compact");
    expect([f(-13000), f(-500), f(500)]).toEqual(["1.3万", "500", "500"]);
  });
});

describe("withLook", () => {
  it("colors marks blue, grays what a highlight leaves out, and names formats", () => {
    const spec = withLook({
      plot: [{ mark: "barX", x: "a" }, { select: "toggleY", as: "$c" }, { select: "highlight", by: "$c" }, { mark: "ruleX", x: 0 }, { mark: "dot", fill: "k" }],
      xTickFormat: "ja-compact",
    });
    const [bar, , highlight, rule, dot] = spec.plot as Record<string, unknown>[];
    expect(bar.fill).toBe("#3460fb");
    expect(highlight.fill).toBe("#cccccc");
    expect(rule.stroke).toBe("#a1a1aa");
    expect(dot.fill).toBe("k");
    expect(typeof spec.xTickFormat).toBe("function");
  });
  it("writes amounts in short form and leaves out labels that repeat a column's name", () => {
    const spec = withLook({ plot: [{ mark: "barY", x: "name", y: "人口" }] }, { locale: "ja" });
    expect((spec.yTickFormat as (v: unknown) => string)(14_000_000)).toBe("1400万");
    expect(spec.xLabel).toBeNull();
    const across = withLook({ plot: [{ mark: "barX", x: "n", y: "name" }] }, { locale: "ja" });
    expect((across.xTickFormat as (v: unknown) => string)(14_000_000)).toBe("1400万");
    expect(withLook({ plot: [{ mark: "barY", x: "name", y: "n" }], xLabel: "県" }).xLabel).toBe("県");
    expect(withLook({ plot: [{ mark: "barY", x: "都道府県", y: "n" }] })).not.toHaveProperty("xLabel");
  });
  it("makes the map an input, inside concats too", () => {
    expect(withLook({ hconcat: [{ map: [{ mark: "dot" }], height: 300 }] })).toEqual({ hconcat: [{ input: "queriaMap", entries: [{ mark: "dot" }], height: 300 }] });
  });
});

describe("usedData", () => {
  it("keeps the data the specs read, and the data their SQL reads", () => {
    const data = { a: { query: "SELECT 1" }, b: { query: "SELECT * FROM a" }, check: { query: "SELECT 2" } };
    expect(Object.keys(usedData(data, [{ plot: [{ mark: "dot", data: { from: "b" } }] }]))).toEqual(["a", "b"]);
  });

  it("puts each data after the data its SQL reads, though it is defined before them", () => {
    const data = { top: { query: "SELECT * FROM city JOIN prefs USING (code)" }, city: { query: "SELECT 1" }, prefs: { query: "SELECT 2" } };
    expect(Object.keys(usedData(data, [{ plot: [{ mark: "barX", data: { from: "top" } }] }]))).toEqual(["city", "prefs", "top"]);
  });

  it("reads no data from the rows a mark is given", () => {
    const data = { a: { query: "SELECT 1" } };
    expect(usedData(data, [{ map: [{ mark: "arrow", data: [{ from: "a", to: "b" }] }] }])).toEqual({});
  });
});

it("hashOf is stable and short", () => {
  expect(hashOf("x")).toBe(hashOf("x"));
  expect(hashOf("x")).not.toBe(hashOf("y"));
  expect(hashOf("x")).toMatch(/^[0-9a-z]{14}$/);
});

describe("withLook colors", () => {
  const interpolate = (spec: Record<string, unknown>) => (withLook({ plot: [], ...spec }).colorInterpolate as ((t: number) => string) | undefined);
  it("colors numbers light to dark blue", () => {
    expect([0, 1].map(interpolate({})!)).toEqual(["#c6dbef", "#08519c"]);
  });
  it("colors a diverging scale red below 0, white at 0 and blue above", () => {
    expect([0, 0.5, 1].map(interpolate({ colorScale: "diverging" })!)).toEqual(["#b2182b", "#f7f7f7", "#2166ac"]);
    expect(interpolate({ colorPivot: 0 })!(0)).toBe("#b2182b");
  });
  it("keeps the spec's own colors", () => {
    expect(interpolate({ colorScheme: "viridis" })).toBeUndefined();
  });
});

describe("withLook legend", () => {
  const plotOf = (spec: Record<string, unknown>) => withLook(spec).plot as Record<string, unknown>[];

  it("adds a color legend and names the colors by the column when a mark colors by one", () => {
    const spec = withLook({ plot: [{ mark: "barY", data: { from: "t" }, x: "week", y: "n", fill: "medium" }] });
    expect(spec.plot).toContainEqual({ legend: "color" });
    expect(spec.colorLabel).toBe("medium");
  });

  it("adds none for a color written as a value, or when the plot has a legend", () => {
    expect(plotOf({ plot: [{ mark: "lineY", data: { from: "t" }, x: "d", y: "n", stroke: "#7846be" }] })).not.toContainEqual({ legend: "color" });
    const own = plotOf({ plot: [{ mark: "dot", data: { from: "t" }, x: "a", y: "b", fill: "kind" }, { legend: "color", as: "$pick" }] });
    expect(own.filter((e) => "legend" in e)).toHaveLength(1);
  });

  it("adds none, and no colors of its own, for a column of colors drawn as written", () => {
    const spec = withLook({ plot: [{ mark: "barX", data: { from: "t" }, x: "n", y: "k", fill: "__color" }], colorScale: "identity" });
    expect(spec.plot).not.toContainEqual({ legend: "color" });
    expect(spec.colorInterpolate).toBeUndefined();
  });
});

describe("withLook reading", () => {
  const line = { mark: "lineY", data: { from: "t" }, x: "d", y: "n", stroke: "kind" };

  it("draws lines 2px wide in x order with values on hover, over a y grid", () => {
    const spec = withLook({ plot: [line, { mark: "barY", data: { from: "t" }, x: "k", y: "n" }] });
    const [l, bar] = spec.plot as Record<string, unknown>[];
    expect(l).toMatchObject({ strokeWidth: 2, sort: { channel: "x" }, tip: { pointer: "x" } });
    expect(bar).not.toHaveProperty("tip");
    expect(spec.yGrid).toBe(true);
  });

  it("gives the first mark the tip, and none when a mark sets one", () => {
    const [bar, dot] = withLook({ plot: [{ mark: "barY", data: { from: "t" }, x: "k", y: "n" }, { mark: "dot", data: { from: "t" }, x: "k", y: "n" }] }).plot as Record<string, unknown>[];
    expect(bar.tip).toMatchObject({ fill: "#ffffff" });
    expect(dot.tip).toBeUndefined();
    const own = withLook({ plot: [line, { mark: "dot", data: { from: "t" }, x: "d", y: "n", tip: true }] }).plot as Record<string, unknown>[];
    expect(own[0]).not.toHaveProperty("tip");
  });

  it("stacks marks that color by a column in the order of its values, unless the spec sets order", () => {
    const rect = { mark: "rectY", data: { from: "t" }, x1: "w", x2: "w2", y: "n", fill: "kind" };
    const [stacked, own, plain] = withLook({ plot: [rect, { ...rect, order: "sum" }, { ...rect, fill: "#7846be" }] }).plot as Record<string, unknown>[];
    expect([stacked.order, own.order, plain.order]).toEqual(["z", "sum", undefined]);
    expect((withLook({ plot: [line] }).plot as Record<string, unknown>[])[0]).not.toHaveProperty("order");
  });

  it("keeps the spec's own width, order, tip and grid, and draws an x grid for barX", () => {
    const own = withLook({ plot: [{ ...line, strokeWidth: 1, sort: null, tip: false }], grid: false });
    expect((own.plot as unknown[])[0]).toEqual(expect.objectContaining({ strokeWidth: 1, sort: null, tip: false }));
    expect(own.yGrid).toBeUndefined();
    expect(withLook({ plot: [{ mark: "barX", data: { from: "t" }, x: "n", y: "k" }] }).xGrid).toBe(true);
    expect(withLook({ plot: [{ mark: "barY", data: { from: "t" }, x: "k", y: "n" }, { mark: "ruleX", x: [1] }] }).yGrid).toBe(true);
    expect(withLook({ plot: [{ mark: "cell", data: { from: "t" }, x: "a", y: "b", fill: "n" }] }).yGrid).toBeUndefined();
  });
});

describe("jaTicks", () => {
  const d = (s: string) => new Date(`${s}T00:00:00Z`);
  it("writes days with 月 under the first tick of a month, months with 年 and years", () => {
    const days = [d("2026-11-22"), d("2026-11-29"), d("2026-12-06")];
    expect(days.map((t, i) => jaTicks(t, i, days))).toEqual(["22\n11月", "29", "6\n12月"]);
    const months = [d("2026-11-01"), d("2026-12-01"), d("2027-01-01")];
    expect(months.map((t, i) => jaTicks(t, i, months))).toEqual(["11月\n2026年", "12月", "1月\n2027年"]);
    expect(jaTicks(d("2026-01-01"), 0, [d("2026-01-01"), d("2027-01-01")])).toBe("2026年");
  });
  it("writes numbers and names as they are", () => {
    expect([jaTicks(2020, 0, [2010, 2020]), jaTicks(2000, 0, [0, 2000]), jaTicks("東京", 0, [])]).toEqual(["2020", "2,000", "東京"]);
  });
  it("writes times with the date under the first time of a day", () => {
    const t = (s: string) => new Date(`${s}Z`);
    const times = [t("2026-12-08T18:00"), t("2026-12-09T00:00"), t("2026-12-09T06:00")];
    expect(times.map((v, i) => jaTicks(v, i, times))).toEqual(["18:00\n12月8日", "0:00\n12月9日", "6:00"]);
  });
});

it("writes the colors named by role in the colors of the tone, and leaves rows as they are", () => {
  const spec = { plot: [{ mark: "barX", data: [{ c: "var(--queria-main)" }], fill: "var(--queria-main, #3460fb)" }], colorRange: ["var(--queria-quiet)", "var(--other)"] };
  const drawn = (tone: "light" | "dark") => withLook(spec, { tone }) as { plot: Record<string, unknown>[]; colorRange: string[] };
  expect([drawn("light").plot[0].fill, drawn("dark").plot[0].fill]).toEqual(["#3460fb", "#7096f8"]);
  expect(drawn("dark").colorRange).toEqual(["#55555e", "var(--other)"]);
  expect(drawn("dark").plot[0].data).toEqual([{ c: "var(--queria-main)" }]);
});

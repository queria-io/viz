import { describe, expect, it } from "vitest";
import { formatOf, hashOf, usedData, withLook } from "./theme.js";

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
  it("grays marks, makes highlighted ones purple, and names formats", () => {
    const spec = withLook({
      plot: [{ mark: "barX", x: "a" }, { select: "toggleY", as: "$c" }, { select: "highlight", by: "$c" }, { mark: "ruleX", x: 0 }, { mark: "dot", fill: "k" }],
      xTickFormat: "ja-compact",
    });
    const [bar, , highlight, rule, dot] = spec.plot as Record<string, unknown>[];
    expect(bar.fill).toBe("#7846be");
    expect(highlight.fill).toBe("#a1a1aa");
    expect(rule.stroke).toBe("#a1a1aa");
    expect(dot.fill).toBe("k");
    expect(typeof spec.xTickFormat).toBe("function");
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
});

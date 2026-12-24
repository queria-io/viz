// @vitest-environment jsdom
import { ROLES } from "../render/look.js";
import { describe, expect, it } from "vitest";
import { specSvg } from "./image.js";
import { inkOn, labeledMark, labelRender } from "./labels.js";

const labels = async (spec: Record<string, unknown>, options = {}): Promise<(string | null)[]> => {
  const svg = new DOMParser().parseFromString(await specSvg(spec, { width: 600, locale: "ja", ...options }), "image/svg+xml");
  return [...svg.querySelectorAll("[aria-label='value label'] text")].map((t) => t.textContent);
};
const rows = [{ name: "東京都", n: 14047594 }, { name: "鳥取県", n: 553407 }, { name: "島", n: 120 }];
const bar = { mark: "barX", data: rows, x: "n", y: "name" };

describe("value labels", () => {
  it("writes the value of each bar in short form", async () => {
    expect((await labels({ plot: [bar] })).sort()).toEqual(["120", "1405万", "55.34万"]);
    expect(await labels({ plot: [bar] }, { locale: "en" })).toContain("14.05M");
  });
  it("writes the part of a stack, not the sum up to it, and leaves out parts without room", async () => {
    const data = [["a", 0.1], ["b", 0.2], ["c", 0.7], ["d", 0.001]].map(([part, n]) => ({ all: "計", part, n }));
    expect((await labels({ plot: [{ mark: "barX", data, x: "n", y: "all", fill: "part" }], xTickFormat: "percent" })).sort()).toEqual(["10%", "20%", "70%"]);
  });
  it("writes the values of each facet in that facet", async () => {
    const data = ["A", "B"].flatMap((p, i) => [{ p, s: "s1", n: 10 + i }, { p, s: "s2", n: 30 + i }]);
    const svg = new DOMParser().parseFromString(await specSvg({ plot: [{ mark: "barX", data, x: "n", y: "s", fy: "p" }] }, { width: 600 }), "image/svg+xml");
    const layers = [...svg.querySelectorAll("[aria-label='value label']")];
    const facets = [...svg.querySelectorAll("[aria-label='bar'] > g:not([aria-label])")];
    expect(layers.map((l) => l.getAttribute("transform"))).toEqual(facets.map((f) => f.getAttribute("transform")));
    expect(new Set(layers.map((l) => l.getAttribute("transform"))).size).toBe(2);
  });
  it("writes the last value of each line, one below the other where they would touch", async () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const group = svg.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "g"));
    const values = { x: [0, 90, 0, 90], y: [50, 40, 50, 44], z: ["a", "a", "b", "b"], channels: { y: { value: [1, 30, 1, 20] } } };
    labelRender({ mark: "lineY" }, { roles: ROLES.light, format: String })([0, 1, 2, 3], {}, values, { width: 100, marginTop: 0, marginLeft: 0, marginRight: 0 }, {}, () => group);
    await Promise.resolve();
    const texts = [...svg.querySelectorAll("text")];
    expect(texts.map((t) => t.textContent)).toEqual(["30", "20"]);
    expect(texts.map((t) => Number(t.getAttribute("y")))).toEqual([28, 58]);
    expect(svg.querySelectorAll("circle")).toHaveLength(2);
  });
  it("adds nothing to a plot that labels itself, shows a shape or turns labels off", () => {
    const of = (plot: Record<string, unknown>, ...marks: Record<string, unknown>[]) => labeledMark(plot, marks);
    expect(of({}, bar)).toBe(bar);
    expect(of({}, bar, { mark: "text", x: "n", y: "name", text: "n" })).toBeUndefined();
    expect(of({}, bar, { mark: "ruleX", x: 0 })).toBe(bar);
    expect(of({}, bar, bar)).toBeUndefined();
    expect(of({}, { ...bar, labels: false })).toBeUndefined();
    expect(of({ xAxis: null }, bar)).toBeUndefined();
    expect(of({ axis: null }, bar)).toBeUndefined();
    expect(of({}, { mark: "barX", x1: "a", x2: "b", y: "name" })).toBeUndefined();
  });
  it("picks ink that can be read on the bar", () => {
    expect([inkOn("#0017c1"), inkOn("rgb(197, 215, 251)"), inkOn("#d2a400")]).toEqual(["#ffffff", "#1a1a1a", "#1a1a1a"]);
  });
});

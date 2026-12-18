// @vitest-environment jsdom
import { expect, it } from "vitest";
import { specSvg } from "./image.js";
import recorded from "./fixtures/land-prices.json";

// Recorded in a browser from queria/reinfolib: the plot is drawn from the answers, without DuckDB.
it("draws a plot from recorded answers", async () => {
  const svg = await specSvg(recorded.spec, { recorded: { versions: {}, answers: recorded.answers } });
  expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="\d+"/);
  expect(svg).toContain("商業地");
  // ja-compact on the x axis
  expect(svg).toContain("200万");
});

const panel = (name: string) => ({
  width: 240, height: 140, xAxis: null, yAxis: null,
  plot: [{ mark: "text", data: [{ name, x: 1, y: 1 }], x: "x", y: "y", text: "name" }],
});

const parse = (svg: string) => new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;

it("keeps a single plot's dimensions with padding", async () => {
  const image = parse(await specSvg(panel("solo")));
  expect(image.getAttribute("width")).toBe("288");
  expect(image.getAttribute("height")).toBe("188");
  expect(image.textContent).toContain("solo");
});

it("exports every panel of nested rows and columns without layout", async () => {
  const image = parse(await specSvg({ hconcat: [panel("left"), { vconcat: [panel("upper"), panel("lower")] }] }));
  expect(image.getAttribute("width")).toBe("528");
  expect(image.getAttribute("height")).toBe("328");
  const plots = [...image.querySelectorAll("svg")];
  expect(plots.map((p) => p.querySelector("text")?.textContent)).toEqual(["left", "upper", "lower"]);
  expect(plots.map((p) => [p.getAttribute("x"), p.getAttribute("y")])).toEqual([["24", "24"], ["264", "24"], ["264", "164"]]);
});

it("turns HTML swatch labels into escaped SVG text and keeps the symbols", async () => {
  const data = [{ x: 1, name: "A & B" }, { x: 2, name: "<test>" }];
  const image = parse(await specSvg({ plot: [{ mark: "dot", data, x: "x", fill: "name" }] }, { theme: "dark" }));
  expect(image.querySelector("foreignObject, test, parsererror")).toBeNull();
  expect(image.textContent).toContain("A & B");
  expect(image.textContent).toContain("<test>");
  expect(image.querySelectorAll("svg[fill^='#']")).toHaveLength(2);
  expect(Number(image.getAttribute("height"))).toBeGreaterThan(279);
});

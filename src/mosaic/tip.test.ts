// @vitest-environment jsdom
import { expect, it } from "vitest";
import { renderDoc } from "./doc.js";
import { withLook } from "./theme.js";

// jsdom has no SVG text measurement. Plot measures a tip in a frame after a pointer event, which can come after the
// last test, so this stays for the whole file.
Object.defineProperty(SVGElement.prototype, "getBBox", { configurable: true, value: () => new DOMRect(0, 0, 120, 40) });

type Spec = Record<string, unknown>;

async function hover(mark: Spec, plot: Spec = {}, title?: string) {
  const el = document.createElement("div");
  const spec = { width: 480, height: 240, plot: [mark], ...plot };
  const doc = await renderDoc(el, { blocks: [{ type: "spec", id: "chart", spec, title }] }, { theme: "dark", locale: "ja" });
  try {
    await doc.settled();
    const svg = el.querySelector("svg");
    const point = svg?.querySelector("circle, g[aria-label=bar] rect");
    if (!svg || !point) throw Error(el.textContent ?? "Missing mark");
    const clientX = Number(point.getAttribute("cx") ?? point.getAttribute("x")) + Number(point.getAttribute("width")) / 2;
    const clientY = Number(point.getAttribute("cy") ?? point.getAttribute("y")) + Number(point.getAttribute("height")) / 2;
    svg.dispatchEvent(new MouseEvent("pointermove", { clientX, clientY }));
    await new Promise(requestAnimationFrame);
    await Promise.resolve();
    const cells = [...el.querySelectorAll('[role="tooltip"] > div > div')];
    return cells.map((c) => c.textContent).join(" ");
  } finally {
    doc.finalize();
  }
}

it("keeps the town and shows both axis labels and units", async () => {
  const mark = { mark: "dot", data: [{ town: "西", a: 826, b: 842 }], title: "town", x: "a", y: "b" };
  const text = await hover(mark, { xLabel: "世帯数（世帯）", yLabel: "増減（人）" });
  expect(text).toContain("西");
  expect(text).toContain("世帯数 826 世帯");
  expect(text).toContain("増減 842 人");
});

it("names a hidden bar axis from the block and leaves the year ungrouped", async () => {
  const mark = { mark: "barY", data: [{ yr: 2045, n: 1697 }], x: "yr", y: "n" };
  const text = await hover(mark, { yAxis: null, yLabel: null, xLabel: null }, "人口 ｜ 推計・人");
  expect(text).toContain("年 2045");
  expect(text).toContain("人口 1,697 人");
});

it("formats ratios only when the tick format calls for it", async () => {
  const mark = { mark: "dot", data: [{ a: 1, b: 0.125 }], x: "a", y: "b" };
  expect(await hover(mark, { yLabel: "Share", yTickFormat: "percent" })).toContain("12.5%");
  expect(await hover({ ...mark, data: [{ a: 1, b: 12.5 }] }, { yLabel: "Share (%)" })).toContain("Share 12.5%");
});

it("respects a custom tip, SQL title, and the opt-out", () => {
  const title = { sql: "town || ':' || population" };
  const tip = { pointer: "y", format: { y: false }, fill: "#333" };
  const spec = { plot: [{ mark: "barY", title, tip }, { mark: "dot", tip: false }] };
  expect(withLook(spec, { tone: "dark" }).plot).toMatchObject(spec.plot);
});

it("only changes dark, fixed ink on outside labels in a dark bar chart", () => {
  const text = { mark: "text", x: "year", y: "n", text: "n", fill: "#153955", dy: -12 };
  const plot = [{ mark: "barY", x: "year", y: "n" }, text, { ...text, fill: "category" }, { ...text, dy: 0 }];
  const marks = withLook({ plot }, { tone: "dark" }).plot as Spec[];
  expect(marks.filter((m) => m.mark).map((m) => m.fill)).toEqual(["#71717a", "#f4f4f5", "category", "#153955"]);
  expect(withLook({ plot }).plot).toContainEqual(text);
});

it("keeps a custom title on its own when a tip object is supplied", async () => {
  const mark = { mark: "dot", data: [{ x: 23, y: 42, note: "See appendix" }], title: "note", x: "x", y: "y", tip: { fontSize: 12 } };
  expect(await hover(mark)).toBe("See appendix");
});

it("uses explicit axis labels before the block title", async () => {
  const mark = { mark: "barX", data: [{ k: "Area", n: 1200 }], x: "n", y: "k" };
  const text = await hover(mark, { xLabel: "世帯数（世帯）" }, "人口 ｜ 人");
  expect(text).toContain("世帯数 1,200 世帯");
  expect(text).not.toContain("人口");
});

it("keeps the field name without inventing a unit for a hidden axis", async () => {
  const mark = { mark: "barY", data: [{ k: "A", amount: 25 }], x: "k", y: "amount" };
  expect(await hover(mark, { yLabel: null, yAxis: null }, "Top five")).toContain("amount 25");
});

it("retains the total of each segment in a stacked bar", async () => {
  const data = [{ k: "A", n: 50, kind: "a" }, { k: "A", n: 50, kind: "b" }];
  const mark = { mark: "barY", x: "k", y: "n", data, fill: "kind" };
  expect(await hover(mark, { yLabel: "Sales (USD)" })).toContain("Sales 50 USD");
});

it("closes the tooltip with Escape and shows it again when the pointer moves", async () => {
  const el = document.createElement("div");
  document.body.append(el);
  const doc = await renderDoc(el, { blocks: [{ type: "spec", id: "chart", spec: { width: 480, height: 240, plot: [{ mark: "barY", data: [{ k: "A", n: 5 }], x: "k", y: "n" }] } }] });
  await doc.settled();
  const svg = el.querySelector("svg");
  const bar = svg?.querySelector("g[aria-label=bar] rect");
  if (!svg || !bar) throw Error("Missing mark");
  const at = { bubbles: true, clientX: Number(bar.getAttribute("x")) + Number(bar.getAttribute("width")) / 2, clientY: Number(bar.getAttribute("y")) + 5 };
  const shown = () => el.querySelectorAll('[role="tooltip"]').length;
  svg.dispatchEvent(new MouseEvent("pointermove", at));
  await new Promise(requestAnimationFrame);
  await Promise.resolve();
  expect(shown()).toBe(1);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(shown()).toBe(0);
  svg.dispatchEvent(new MouseEvent("pointermove", at));
  expect(shown()).toBe(1);
  doc.finalize();
  el.remove();
});

it("puts the tooltip next to the pointer, not at the row's point", async () => {
  const el = document.createElement("div");
  const spec = { width: 480, height: 240, plot: [{ mark: "barX", data: [{ age: "a", n: 100 }], x: "n", y: "age" }] };
  const doc = await renderDoc(el, { blocks: [{ type: "spec", id: "chart", spec }] }, { locale: "ja" });
  try {
    await doc.settled();
    const svg = el.querySelector("svg");
    const bar = svg?.querySelector("g[aria-label=bar] rect");
    if (!svg || !bar) throw Error(el.textContent ?? "Missing mark");
    // 20px above the middle of the bar, where Plot puts the row's point.
    const clientX = Number(bar.getAttribute("x")) + Number(bar.getAttribute("width")) / 2;
    const clientY = Number(bar.getAttribute("y")) + Number(bar.getAttribute("height")) / 2 - 20;
    svg.dispatchEvent(new MouseEvent("pointermove", { clientX, clientY, bubbles: true }));
    await new Promise(requestAnimationFrame);
    const box = el.querySelector<HTMLElement>('[role="tooltip"]');
    // jsdom measures every box as empty, so the tooltip goes below the point it is placed at, 14px down.
    expect(box?.style.top).toBe(`${clientY + 14}px`);
  } finally {
    doc.finalize();
  }
});

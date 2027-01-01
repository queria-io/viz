// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { tableFromArrays, tableToIPC } from "@uwdata/flechette";
import { isSelection, type Connector } from "@uwdata/mosaic-core";
import { renderDoc, usesBrush } from "./doc.js";

it("reads title and description through the same coordinator as text blocks", async () => {
  const el = document.createElement("div");
  const onMetadata = vi.fn();
  const query = async ({ type, sql }: { type: string; sql: string }) => {
    if (type === "exec") return;
    return tableToIPC(tableFromArrays({ value: sql.includes("town") ? ["<b>桜堤二丁目</b>"] : [1394000] }), { format: "stream" });
  };
  const view = await renderDoc(el, {
    title: ":value{from=t value=town}の人口",
    description: ":value{from=t value=n unit=人}",
    blocks: [{ type: "text", id: "a", markdown: ":value{from=t value=town}" }],
  }, { onMetadata, locale: "ja", connector: { query } as Connector });
  try {
    await view.settled();
    expect(onMetadata).toHaveBeenCalledWith({ title: "<b>桜堤二丁目</b>の人口", description: "139.4万人" });
    expect(el.textContent).toBe("<b>桜堤二丁目</b>");
    expect(el.querySelector("b")).toBeNull();
  } finally {
    view.finalize();
  }
});

it("does not query metadata unless requested", async () => {
  const view = await renderDoc(document.createElement("div"), { title: ":value{from=t value=n}", blocks: [] });
  await view.settled();
  view.finalize();
});

it("updates the title on parameter changes", async () => {
  const onMetadata = vi.fn();
  const query = async ({ type, sql }: { type: string; sql: string }) => {
    if (type === "exec") return;
    return tableToIPC(tableFromArrays({ value: sql.includes("2030") ? ["新"] : ["旧"] }), { format: "stream" });
  };
  const view = await renderDoc(document.createElement("div"), {
    title: ':value[地域]{from=t sql="first(town) filter (where year = $year)"}',
    params: { year: 2025 },
    blocks: [],
  }, { onMetadata, connector: { query } as Connector });
  try {
    await view.settled();
    expect(onMetadata).toHaveBeenLastCalledWith({ title: "旧", description: "" });
    const year = view.params.get("year");
    if (!year || isSelection(year)) throw new Error("missing year");
    await year.update(2030);
    await view.settled();
    expect(onMetadata).toHaveBeenLastCalledWith({ title: "新", description: "" });
  } finally {
    view.finalize();
  }
});

it("uses fallback text without leaking query errors into metadata", async () => {
  const onMetadata = vi.fn();
  const query = async () => { throw new Error("internal query details"); };
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const view = await renderDoc(document.createElement("div"), {
    title: ":value[地域]{from=t value=name}",
    description: ":value{from=t}",
    blocks: [],
  }, { onMetadata, connector: { query } as Connector });
  try {
    await view.settled();
    expect(onMetadata).toHaveBeenCalledWith({ title: "地域", description: "–" });
  } finally {
    view.finalize();
    error.mockRestore();
  }
});

it("draws figures and numbers of the grid layout on cards, and not text or inputs that filter", async () => {
  const el = document.createElement("div");
  const place = { x: 0, y: 0, w: 6, h: 4 };
  const plot = { plot: [{ mark: "dot", data: [{ a: 1 }], x: "a" }] };
  const blocks = [
    { type: "spec" as const, id: "plot", place, spec: plot },
    { type: "spec" as const, id: "menu", place, spec: { input: "menu", options: ["a"] } },
    { type: "text" as const, id: "text", place, markdown: "a" },
  ];
  const connector = { query: async () => undefined } as unknown as Connector;
  const cards = () => [...el.querySelectorAll<HTMLElement>(".queria-card")].map((b) => b.dataset.block);
  const grid = await renderDoc(el, { layout: "grid", blocks }, { connector });
  expect(cards()).toEqual(["plot"]);
  grid.finalize();
  const flow = await renderDoc(el, { layout: "flow", blocks }, { connector });
  expect(cards()).toEqual([]);
  flow.finalize();
});

it("leaves room for the card, the title and what the page adds under a plot", async () => {
  const el = document.createElement("div");
  const spec = { plot: [{ mark: "dot", data: [{ a: 1 }], x: "a" }] };
  const view = await renderDoc(el, { layout: "grid", blocks: [{ type: "spec", id: "p", title: "T", place: { x: 0, y: 0, w: 6, h: 4 }, spec }] }, { reserve: () => 28 });
  await view.settled();
  // 4 rows of 64px and 3 gaps of 12px, without 24px of the card, 32px of the title and 28px reserved
  expect(el.querySelector("svg")?.getAttribute("height")).toBe("208");
  view.finalize();
});

it("shows a description under the title with its values", async () => {
  const el = document.createElement("div");
  const query = async ({ type }: { type: string }) => (type === "exec" ? undefined : tableToIPC(tableFromArrays({ value: [42] }), { format: "stream" }));
  const view = await renderDoc(el, { blocks: [{ type: "text", id: "a", title: "T", description: "At most :value{from=t value=n unit=%}", markdown: "" }] }, { locale: "en", connector: { query } as Connector });
  await view.settled();
  expect(el.querySelector(".queria-block-description")?.textContent).toBe("At most 42%");
  view.finalize();
});

it("draws the grid layout in one column, in reading order, in a narrow element", async () => {
  const spec = { plot: [{ mark: "dot", data: [{ a: 1 }], x: "a" }] };
  const block = (id: string, x: number, y: number) => ({ type: "spec" as const, id, title: "T", place: { x, y, w: 6, h: 4 }, spec });
  const drawnAt = async (width: number) => {
    const el = document.createElement("div");
    Object.defineProperty(el, "clientWidth", { value: width });
    const view = await renderDoc(el, { layout: "grid", blocks: [block("c", 0, 4), block("b", 6, 0), block("a", 0, 0)] }, { reserve: () => 28 });
    await view.settled();
    const boxes = [...el.querySelectorAll<HTMLElement>(".queria-block")];
    const drawn = { ids: boxes.map((b) => b.dataset.block).join(""), row: boxes[0].style.gridRow, height: el.querySelector("svg")?.getAttribute("height") };
    view.finalize();
    return drawn;
  };
  // The card grows with the line the page adds, instead of the figure giving it room.
  expect(await drawnAt(360)).toEqual({ ids: "abc", row: "", height: "236" });
  expect(await drawnAt(1000)).toEqual({ ids: "cba", row: "5 / span 4", height: "208" });
});

it("draws a log scale on a Japanese page", async () => {
  const el = document.createElement("div");
  const spec = { plot: [{ mark: "dot", data: [{ a: 1, b: 1 }, { a: 5000, b: 2 }], x: "a", y: "b" }], xScale: "log" };
  const onError = vi.fn();
  const view = await renderDoc(el, { blocks: [{ type: "spec", id: "p", spec }] }, { locale: "ja", onError });
  await view.settled();
  expect(onError).not.toHaveBeenCalled();
  expect([...el.querySelectorAll('[aria-label="x-axis tick label"] text')].map((t) => t.textContent)).toContain("1,000");
  view.finalize();
});

it("runs and records an Arrow-only source without reusing stale versioned answers", async () => {
  const el = document.createElement("div");
  const arrow = vi.fn(async () => tableToIPC(tableFromArrays({ value: [42] }), { format: "stream" })!);
  const doc = { blocks: [{ id: "n", type: "text" as const, markdown: ":value{from=t value=n}" }] };
  const view = await renderDoc(el, doc, { connection: { arrow }, record: true });
  try {
    await view.settled();
    expect(el.textContent).toBe("42");
    const { versions, answers } = await view.recorded();
    expect(versions).toEqual({});
    expect(Object.keys(answers).length).toBeGreaterThan(0);
    arrow.mockClear();
    const next = await renderDoc(document.createElement("div"), doc, {
      connection: { arrow }, recorded: { answers, versions: { t: "old" } },
    });
    try {
      await next.settled();
      expect(arrow).toHaveBeenCalled();
    } finally {
      next.finalize();
    }
  } finally {
    view.finalize();
  }
});

it("detects nested brushes for recorded table replay without scanning data rows", () => {
  for (const select of ["interval", "intervalX", "intervalY", "intervalXY"]) {
    expect(usesBrush({ hconcat: [{ vconcat: [{ plot: [{ select }] }] }] })).toBe(true);
  }
  expect(usesBrush({ input: "range" })).toBe(true);
  expect(usesBrush({ plot: [{ select: "toggleX" }], data: [{ input: "range" }] })).toBe(false);
});

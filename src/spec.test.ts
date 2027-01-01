// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { renderSpec, type Spec } from "./spec.js";

const plot: Spec = {
  plot: [{ mark: "barY", data: [{ x: "A", y: 3, format: "compact" }], x: "x", y: "y" }],
};

it("uses native plot defaults, layouts and params without a document", async () => {
  const el = document.createElement("div");
  const view = await renderSpec(el, {
    params: { year: 2025 },
    plotDefaults: { width: 371 },
    hconcat: [plot, plot],
  });
  try {
    await view.settled();
    expect(view.params.get("year")?.value).toBe(2025);
    expect(el.querySelectorAll('svg[width="371"]')).toHaveLength(2);
    expect(el.querySelectorAll('[aria-label="bar"] rect')).toHaveLength(2);
  } finally {
    view.finalize();
  }
  expect(el.children.length).toBe(0);
});

it("does not remove newer content or let a plot open unsafe links", async () => {
  const el = document.createElement("div");
  const one = await renderSpec(el, plot);
  const two = await renderSpec(el, {
    plot: [{ mark: "dot", data: [{ x: 2, link: "data:text/plain,unsafe" }], x: "x", href: "link" }],
  });
  one.finalize();
  try {
    await two.settled();
    expect(el.querySelector("a")).not.toBeNull();
    expect(el.innerHTML).not.toContain("data:text/plain");
  } finally {
    two.finalize();
  }
});

it("rejects Doc formats before starting a draw", async () => {
  const el = document.createElement("div");
  await expect(renderSpec(el, { vconcat: [{ ...plot, xTickFormat: "abs-compact" }] }))
    .rejects.toThrow(/viewer.*abs-compact/);
});

it("sends data definitions to the supplied connector and never falls back to REST", async () => {
  const el = document.createElement("div");
  const spec: Spec = { ...plot, data: { test: { type: "table", query: "SELECT 42 AS n" } } };
  const query = vi.fn(async (): Promise<never> => { throw new Error("test connector"); });
  await expect(renderSpec(el, spec, { connector: { query } })).rejects.toThrow("test connector");
  expect(query.mock.calls.flat()).toContainEqual(expect.objectContaining({ type: "exec", sql: expect.stringContaining("SELECT 42") }));
  await expect(renderSpec(el, spec)).rejects.toThrow("Supply a Mosaic connector");
  expect(el.children.length).toBe(0);
});

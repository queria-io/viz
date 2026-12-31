// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { renderDoc, renderSpec, type Doc } from "./viewer.js";

const map = { map: [{ mark: "dot", data: [{ lat: 1, lon: 2 }], latitude: "lat", longitude: "lon" }] };
const doc: Doc = { blocks: [{ id: "a", type: "spec", spec: { vconcat: [{ hconcat: [map, map] }] } }] };

it("draws inline rows without loading a map", async () => {
  const el = document.createElement("div");
  const loadMap = vi.fn();
  const view = await renderSpec(el, {
    plot: [{ mark: "barY", data: [{ city: "A", n: 7 }, { city: "B", n: 4 }], x: "city", y: "n" }],
  }, { loadMap });
  try {
    await view.settled();
    expect(el.querySelectorAll('g[aria-label="bar"] rect')).toHaveLength(2);
    expect(loadMap).not.toHaveBeenCalled();
  } finally {
    view.finalize();
  }
});

it("requires a loader for nested maps before replacing the current view", async () => {
  const el = document.createElement("div");
  el.textContent = "keep";
  await expect(renderDoc(el, doc)).rejects.toThrow("loadMap");
  expect(el.textContent).toBe("keep");
});

it("shares a map loader within a document and leaves a newer document intact", async () => {
  const el = document.createElement("div");
  const queriaMap = vi.fn(() => document.createElement("div"));
  let finish!: () => void;
  const ready = new Promise<void>((resolve) => { finish = resolve; });
  const loadMap = vi.fn(async () => { await ready; return { queriaMap }; });
  const pending = renderDoc(el, doc, { loadMap });
  const current = await renderDoc(el, { blocks: [{ type: "text", id: "t", markdown: "new" }] });
  finish();
  const old = await pending;
  await old.settled();
  old.finalize();
  try {
    expect(loadMap).toHaveBeenCalledTimes(1);
    expect(queriaMap).toHaveBeenCalledTimes(2);
    expect(el.textContent).toContain("new");
  } finally {
    current.finalize();
  }
});

it.each(["throw", "reject"])("isolates a map loader failure (%s) to the affected views", async (mode) => {
  const el = document.createElement("div");
  const error = new Error("Map module unavailable");
  const onError = vi.fn();
  const loadMap = vi.fn(() => {
    if (mode === "throw") throw error;
    return Promise.reject(error);
  });
  const chart = { plot: [{ mark: "barY", data: [{ city: "A", n: 7 }], x: "city", y: "n" }] };
  const view = await renderDoc(el, {
    blocks: [
      { type: "spec", id: "map", spec: map },
      { type: "spec", id: "mixed", spec: { hconcat: [map, chart] } },
      { type: "spec", id: "chart", spec: chart },
    ],
  }, { loadMap, onError });
  try {
    await view.settled();
    expect(loadMap).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    expect([...el.querySelectorAll(".queria-error")].map((e) => e.textContent)).toEqual([error.message, error.message]);
    for (const id of ["mixed", "chart"]) {
      expect(el.querySelectorAll(`[data-block="${id}"] g[aria-label="bar"] rect`)).toHaveLength(1);
    }
    expect(el.querySelector('[data-block="chart"] .queria-error')).toBeNull();
  } finally {
    view.finalize();
  }
});

// @vitest-environment jsdom
import type { Map as MapLibreMap } from "maplibre-gl";
import { expect, it, vi } from "vitest";
import { drawRegion, isDrawingAt } from "./draw.js";

const square = [[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]];
const { terra } = vi.hoisted(() => ({
  terra: {
    finish: undefined as ((id: string) => void) | undefined,
    start: () => undefined,
    on: (_: string, f: (id: string) => void) => (terra.finish = f),
    setMode: vi.fn(),
    selectFeature: vi.fn(),
    clear: vi.fn(),
    removeFeatures: vi.fn(),
    getSnapshotFeature: (id: string) => ({ id, geometry: { type: "Polygon", coordinates: [square] } }),
    getSnapshot: () => ["old", "new"].map((id) => terra.getSnapshotFeature(id)),
  },
}));
vi.mock("terra-draw", () => ({ TerraDraw: function () { return terra; }, TerraDrawFreehandMode: class {}, TerraDrawPolygonMode: class {}, TerraDrawSelectMode: class {} }));
vi.mock("terra-draw-maplibre-gl-adapter", () => ({ TerraDrawMapLibreGLAdapter: class {} }));

it("draws one region at a time, and leaves the marks alone while a tool is on", async () => {
  const map = { addLayer: () => undefined, on: () => undefined } as unknown as MapLibreMap;
  const el = document.createElement("div");
  const onRegion = vi.fn();
  drawRegion(el, map, { tone: "light", locale: "ja", onRegion, onError: (e) => { throw e; } });
  const [move, , polygon, clear] = el.querySelectorAll("button");
  expect(isDrawingAt(map)).toBe(false);
  expect(clear.style.display).toBe("none");

  polygon.click();
  expect(isDrawingAt(map, { lng: 9, lat: 9 })).toBe(true);
  expect(el.querySelector(".queria-map-draw-hint")?.textContent).toContain("最初の角");
  await vi.waitFor(() => expect(terra.setMode).toHaveBeenLastCalledWith("polygon"));

  terra.finish?.("new");
  expect(onRegion).toHaveBeenLastCalledWith(square);
  await vi.waitFor(() => expect(terra.selectFeature).toHaveBeenCalledWith("new"));
  expect(terra.removeFeatures).toHaveBeenCalledWith(["old"]);
  expect(move.getAttribute("aria-pressed")).toBe("true");
  // The region itself can be dragged; the marks beside it can be clicked again.
  expect(isDrawingAt(map, { lng: 1, lat: 1 })).toBe(true);
  expect(isDrawingAt(map, { lng: 9, lat: 9 })).toBe(false);

  clear.click();
  expect(onRegion).toHaveBeenLastCalledWith(null);
  await vi.waitFor(() => expect(terra.clear).toHaveBeenCalled());
  expect(isDrawingAt(map, { lng: 1, lat: 1 })).toBe(false);
});

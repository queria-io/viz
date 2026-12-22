import type { Map as MapLibreMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import { DeckPoints, gridRows, meshOf, withTransform } from "./points.js";

it("the grid uses the 1st, 2nd and 3rd level of the grid square codes as the map zooms in", () => {
  expect(meshOf(4)).toEqual([2 / 3, 1]);
  expect(meshOf(8)).toEqual([1 / 12, 1 / 8]);
  expect(meshOf(12)).toEqual([1 / 120, 1 / 80]);
});

it("grid rows become the squares of the grid square codes", () => {
  // 5339 is the 1st level square of central Tokyo: 35°20' to 36°N, 139° to 140°E
  const [r] = gridRows([{ iy: 53, ix: 139, count: 3 }], meshOf(4));
  expect(r.count).toBe(3);
  expect((r.geometry as { coordinates: number[][][] }).coordinates[0][0]).toEqual([139, 35.333333]);
});

describe("withTransform", () => {
  it("reads the camera's transform on a map without one, as MapLibre 6 has", () => {
    const camera = { transform: { height: 300 } };
    const map: { _camera: typeof camera; transform?: { height: number } } = { _camera: camera };
    withTransform(map);
    camera.transform = { height: 400 };
    expect(map.transform?.height).toBe(400);
  });

  it("builds the transform from the projected camera of MapLibre 6.22", () => {
    const map: { _camera: object; transform?: { height: number; _nearZ: number; _farZ: number } } = {
      _camera: { projectedCamera: { height: 400, nearZ: 8, farZ: 900, elevation: 0 } },
    };
    withTransform(map);
    expect(map.transform).toEqual({ height: 400, _nearZ: 8, _farZ: 900, elevation: 0 });
  });

  it("keeps the transform of a map that has one", () => {
    const map = { transform: { height: 300 }, _camera: { transform: { height: 1 } } };
    withTransform(map);
    expect(map.transform.height).toBe(300);
  });
});

it("a pixel is picked once until the map draws another frame", () => {
  const onRender: (() => void)[] = [];
  const map = { on: (_: string, f: () => void) => onRender.push(f) } as unknown as MapLibreMap;
  const points = new DeckPoints(map, "a");
  const pickObject = vi.fn(() => ({ index: 3 }));
  Reflect.set(points, "current", { pickObject });
  expect([points.pickIndex({ x: 1, y: 2 }), points.pickIndex({ x: 1, y: 2 })]).toEqual([3, 3]);
  expect(pickObject).toHaveBeenCalledTimes(1);
  onRender.forEach((f) => f());
  points.pickIndex({ x: 1, y: 2 });
  points.pickIndex({ x: 1, y: 3 });
  expect(pickObject).toHaveBeenCalledTimes(3);
});

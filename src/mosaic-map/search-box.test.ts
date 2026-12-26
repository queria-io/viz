// @vitest-environment jsdom
import { Coordinator, Param } from "@uwdata/mosaic-core";
import { afterEach, expect, it, vi } from "vitest";
import { queriaMap } from "./map.js";

const { map } = vi.hoisted(() => ({
  map: {
    once: (_: string, f: () => void) => f(),
    on: () => undefined,
    addSource: () => undefined,
    addLayer: () => undefined,
    getSource: () => undefined,
    resize: () => undefined,
    flyTo: () => undefined,
    getZoom: () => 10,
    getStyle: () => ({}),
    getCenter: () => ({ lat: 35.68, lng: 139.76 }),
  },
}));

vi.mock("maplibre-gl", () => ({
  getVersion: () => "5.0.0",
  Map: function () { return map; },
  Marker: class { setLngLat() { return this; } addTo() { return this; } remove() {} on() {} },
}));

afterEach(() => { vi.unstubAllGlobals(); });

it("keeps the list closed once a place is picked, while another search is still waiting", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  vi.stubGlobal("fetch", async () => Response.json({ version: 8, sources: {}, layers: [] }));
  const run = vi.fn(async ({ q }: { q: string }) => [{ label: q, latitude: 35.68, longitude: 139.76 }]);
  const params = new Map([["latitude", Param.value<unknown>(null)], ["longitude", Param.value<unknown>(null)]]);
  const el = queriaMap(new Coordinator(), { params, tone: "light", functions: { places: { run } } }, {
    entries: [{ select: "click", latitude: "$latitude", longitude: "$longitude", search: "places" }],
  });
  const input = await vi.waitUntil(() => el.querySelector("input"));
  const type = (q: string) => {
    input.value = q;
    input.dispatchEvent(new Event("input"));
  };
  type("東京");
  const first = await vi.waitUntil(() => el.querySelector("li"));
  type("東京駅");
  first.click();
  await new Promise((done) => setTimeout(done, 400));
  expect(input.value).toBe("東京");
  expect(el.querySelectorAll("li")).toHaveLength(0);
});

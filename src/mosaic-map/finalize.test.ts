// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderDoc, type Doc } from "../mosaic/with-map.js";

const { made } = vi.hoisted(() => ({ made: [] as { removed: boolean }[] }));

vi.mock("@deck.gl/mapbox", () => ({ MapboxOverlay: class {} }));
vi.mock("@deck.gl/layers", () => ({ ScatterplotLayer: class {} }));
vi.mock("maplibre-gl", () => ({
  getVersion: () => "5.0.0",
  Map: class {
    removed = false;
    constructor() {
      made.push(this);
    }
    once() {}
    remove() {
      this.removed = true;
    }
  },
}));

let answer: () => void = () => undefined;

beforeEach(() => {
  made.length = 0;
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  vi.stubGlobal("fetch", () => new Promise((done) => (answer = () => done(Response.json({ version: 8, sources: {}, layers: [] })))));
});
afterEach(() => { vi.unstubAllGlobals(); });

const doc: Doc = { blocks: [{ id: "m", type: "spec", spec: { map: [{ mark: "dot", data: [{ latitude: 35.68, longitude: 139.76 }], latitude: "latitude", longitude: "longitude" }] } }] };
const later = () => new Promise((done) => setTimeout(done, 50));

it("makes no map when the document is finalized while the style is loading", async () => {
  const view = await renderDoc(document.createElement("div"), doc);
  await later();
  view.finalize();
  answer();
  await later();
  expect(made.filter((m) => !m.removed)).toEqual([]);
});

it("removes the map made before the document is finalized", async () => {
  const view = await renderDoc(document.createElement("div"), doc);
  await later();
  answer();
  await later();
  expect(made).toHaveLength(1);
  view.finalize();
  expect(made[0].removed).toBe(true);
});

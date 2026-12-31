import { afterEach, expect, it, vi } from "vitest";
import { loadMapStyle, type MapContext, type MapMark } from "./map.js";

const ctx: MapContext = { params: new Map(), tone: "light", preferLiteBasemap: true };
const dot: MapMark = { mark: "dot", data: { from: "places" }, latitude: "y", longitude: "x" };
const style = { version: 8, sources: { protomaps: { type: "vector" } }, layers: [{ id: "earth", type: "background" }] };

afterEach(() => vi.unstubAllGlobals());

it("uses the point style for visible dots and keeps the key and theme", async () => {
  const fetch = vi.fn(async (_url: string) => Response.json(style));
  vi.stubGlobal("fetch", fetch);
  await loadMapStyle({ ...ctx, tone: "dark", mapKey: "a&b" }, {
    entries: [dot, { select: "toggle", as: "$x" }, { mark: "area", visible: false, data: [] }],
  });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["https://maps.queria.io/v1/styles/mcp-dark.json?key=a%26b"]);
});

it("keeps standard defaults, explicit backgrounds, overlays and mixed layers", async () => {
  const fetch = vi.fn(async (_url: string) => Response.json(style));
  vi.stubGlobal("fetch", fetch);
  const entries = [dot];
  await loadMapStyle({ ...ctx, preferLiteBasemap: undefined }, { entries });
  await loadMapStyle(ctx, { entries, basemap: "standard" });
  await loadMapStyle(ctx, { entries, basemap: "photo" });
  await loadMapStyle(ctx, { entries, layers: ["road"] });
  await loadMapStyle(ctx, { entries: [dot, { mark: "area", data: [], fill: "population" }] });
  await loadMapStyle(ctx, { entries: [{ ...dot, visible: false }] });
  expect(fetch.mock.calls.map(([url]) => url.split("/").pop())).toEqual([
    "light.json", "light.json", "minimal-photo.json", "light.json?layers=road", "minimal-light.json", "light.json",
  ]);
});

it.each([() => new Response("", { status: 404 }), () => Response.json({}), () => Promise.reject(new Error("offline"))])(
  "retries the standard style on an unavailable point style",
  async (fail) => {
    const fetch = vi.fn(async (_url: string) => Response.json(style)).mockImplementationOnce(async () => fail());
    vi.stubGlobal("fetch", fetch);
    expect(await loadMapStyle(ctx, { entries: [dot] })).toEqual(style);
    expect(fetch.mock.calls.map(([url]) => url.split("/").pop())).toEqual(["mcp-light.json", "light.json"]);
  },
);

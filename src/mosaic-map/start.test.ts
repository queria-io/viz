// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { queriaMap } from "./map.js";

vi.mock("./layers.js", () => ({
  loadMaplibre: async () => ({}),
  loadStyle: () => new Promise(() => undefined),
}));

it("connects independent dots before the style arrives but waits for camera-dependent layers", async () => {
  const dot = { mark: "dot" as const, latitude: "y", longitude: "x", data: { from: "points" } };
  const ctx = { params: new Map(), tone: "light" as const, pending: new Set<Promise<unknown>>() };
  const coordinator = { connect: vi.fn(), query: vi.fn() };
  queriaMap(coordinator, ctx, { entries: [dot, { select: "toggle", columns: ["group_id"], as: "$group" }] });
  queriaMap(coordinator, ctx, { entries: [{ ...dot, minZoom: 5 }] });
  queriaMap(coordinator, ctx, { entries: [dot, { mark: "grid", latitude: "y", longitude: "x", data: dot.data }] });
  await Promise.resolve();
  expect(coordinator.connect).toHaveBeenCalledTimes(1);
  expect(coordinator.connect.mock.calls[0][0].keys).toContain("group_id");
  expect(ctx.pending.size).toBeGreaterThan(0);
});

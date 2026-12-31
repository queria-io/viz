import type { Map as MapLibreMap, Point } from "maplibre-gl";
import { expect, it, vi } from "vitest";
import { rowsTable } from "./map.js";
import { DeckPoints } from "./points.js";

const { added } = vi.hoisted(() => ({ added: [] as ((point: Point) => string[])[] }));

vi.mock("maplibre-gl", () => ({ Map: class {}, Popup: class {} }));
vi.mock("@deck.gl/mapbox", () => ({ MapboxOverlay: class { setProps() {} pickObject = ({ x }: { x: number }) => ({ index: x }); } }));
vi.mock("@deck.gl/layers", () => ({ ScatterplotLayer: class {} }));
vi.mock("./tooltip.js", () => ({ mapTooltip: () => ({ add: (textAt: (point: Point) => string[]) => (added.push(textAt), () => undefined) }) }));

it("writes the dates of a dot in ISO 8601, and no line for an empty cell", async () => {
  const map = { on: () => undefined, addControl: () => undefined } as unknown as MapLibreMap;
  const rows = [
    { latitude: 35.6, longitude: 139.7, name: "A", price: 1200, opened: new Date("2024-01-31"), memo: null },
    { latitude: 35.7, longitude: 139.8, name: null, price: null, opened: null, memo: null },
  ];
  const layer = { latitude: "latitude", longitude: "longitude", label: "name", popup: ["price", "opened", "memo"] };
  await new DeckPoints(map, "a").draw(rowsTable(rows), layer, { locale: "ja" });
  const at = (x: number) => added[0]({ x, y: 0 } as Point);
  expect(at(0)).toEqual(["A\nprice: 1200\nopened: 2024-01-31"]);
  expect(at(1)).toEqual([]);
});

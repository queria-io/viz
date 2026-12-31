import type { Map as MapLibreMap, Point } from "maplibre-gl";
import { expect, it, vi } from "vitest";
import { rowsTable } from "./map.js";
import { DeckPoints } from "./points.js";

const { added } = vi.hoisted(() => ({ added: [] as ((point: Point) => string[])[] }));

vi.mock("maplibre-gl", () => ({ Map: class {}, Popup: class {} }));
vi.mock("@deck.gl/mapbox", () => ({ MapboxOverlay: class { setProps() {} pickObject = ({ x }: { x: number }) => ({ index: x }); } }));
const { scatter } = vi.hoisted(() => ({ scatter: vi.fn() }));
vi.mock("@deck.gl/layers", () => ({ ScatterplotLayer: class { constructor(props: unknown) { scatter(props); } } }));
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

it("passes packed doubles and a constant color, retaining per-point colors for a channel", async () => {
  const map = { on: () => undefined, addControl: () => undefined } as unknown as MapLibreMap;
  const points = new DeckPoints(map, "dots");
  const table = rowsTable([{ x: 139.123456789, y: 35, g: "a" }, { x: 140, y: 36, g: "b" }]);
  const layer = { longitude: "x", latitude: "y", colorRange: ["#123456"], opacity: 0.5 };
  await points.draw(table, layer, {});
  const fixed = scatter.mock.lastCall?.[0];
  expect(fixed.getFillColor).toEqual([18, 52, 86, 128]);
  expect(fixed.data).toEqual({ length: 2, attributes: { getPosition: { value: new Float64Array([139.123456789, 35, 140, 36]), size: 2 } } });
  expect(points.pick({ x: 1, y: 0 })).toEqual([140, 36]);
  await points.draw(table, { ...layer, color: "g", colorRange: ["#123456", "#abcdef"] }, {});
  expect(scatter.mock.lastCall?.[0].data.attributes.getFillColor.value).toEqual(new Uint8Array([18, 52, 86, 128, 171, 205, 239, 128]));
});

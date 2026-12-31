// Many points on a map. deck.gl draws "dot" marks from the Arrow columns as typed arrays, and "grid" marks count the
// points in the squares of Japan's grid square codes (地域メッシュ) in DuckDB. deck.gl is loaded on first use.
import type { IControl, Map as MapLibreMap } from "maplibre-gl";
import { drawnOver } from "./draw.js";
import { colorOptions, colorScale, loadMaplibre, textOf, type AddedMapLayer, type MapLayer } from "./layers.js";
import type { Tone } from "./tone.js";
import { mapTooltip } from "./tooltip.js";
import { type MapColors, mapColors } from "./palette.js";

/** A result of Mosaic's coordinator, read by its columns */
export type ArrowTable = {
  numRows: number;
  getChild(name: string): { toArray(): ArrayLike<unknown>; at(i: number): unknown } | null;
  toArray(): Record<string, unknown>[];
};

/** The grid square codes by zoom, as [degrees of latitude, of longitude]: 1st (80km), 2nd (10km) and 3rd (1km) level */
const MESH: [number, [number, number]][] = [
  [6.5, [2 / 3, 1]],
  [9.5, [1 / 12, 1 / 8]],
  [Infinity, [1 / 120, 1 / 80]],
];

/** The size of the grid's squares at a zoom, as [degrees of latitude, of longitude] */
export const meshOf = (zoom: number): [number, number] => (MESH.find(([z]) => zoom < z) ?? MESH[MESH.length - 1])[1];

/** Rows of a grid count (iy, ix, count) as squares of GeoJSON */
export const gridRows = (rows: Record<string, unknown>[], [dy, dx]: [number, number]): Record<string, unknown>[] =>
  rows.map((r) => {
    const [x, y] = [Number(r.ix) * dx, Number(r.iy) * dy];
    const ring = [
      [x, y],
      [x + dx, y],
      [x + dx, y + dy],
      [x, y + dy],
      [x, y],
    ].map(([a, b]) => [Number(a.toFixed(6)), Number(b.toFixed(6))]);
    return { geometry: { type: "Polygon", coordinates: [ring] }, count: Number(r.count) };
  });

const rgba = (hex: string, alpha: number): [number, number, number, number] =>
  [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), Math.round(alpha * 255)];

type Overlay = {
  setProps(props: { layers: unknown[] }): void;
  pickObject(o: { x: number; y: number; radius?: number; layerIds?: string[] }): { index: number } | null;
};

/** What a dot layer reads: the columns of the position, the color and the text shown on hover */
export type DotLayer = MapLayer & { latitude: string; longitude: string };

/**
 * The deck.gl overlay of a map, shared by its dot layers. In interleaved mode deck.gl keeps one Deck per map, so the
 * layers of every dot mark are set together, or each one would replace the others.
 */
type Shared = {
  overlay: Promise<Overlay>;
  /** The layers by id, in the order they were first drawn; null for a layer cleared */
  layers: Map<string, unknown>;
};

const shared = new WeakMap<MapLibreMap, Shared>();

/** What deck.gl reads of MapLibre's transform: the size, the clip planes and the elevation of the camera */
const transformOf = (camera: { projectedCamera: { height: number; nearZ: number; farZ: number; elevation?: number } }) => {
  const c = camera.projectedCamera;
  return { height: c.height, _nearZ: c.nearZ, _farZ: c.farZ, elevation: c.elevation };
};

/**
 * deck.gl's MapboxOverlay reads `map.transform`, which MapLibre 6 removed: its camera has the transform (an older
 * 6 build) or only the projected camera. Give such a map a `transform` that reads the camera's, so the points are
 * drawn with both versions.
 */
export const withTransform = (map: object): void => {
  if ("transform" in map || !("_camera" in map)) return;
  const camera = map._camera;
  if (typeof camera !== "object" || camera === null) return;
  if ("transform" in camera) Object.defineProperty(map, "transform", { configurable: true, get: () => camera.transform });
  else if ("projectedCamera" in camera) Object.defineProperty(map, "transform", { configurable: true, get: () => transformOf(camera as Parameters<typeof transformOf>[0]) });
};

/** Points drawn by deck.gl in the MapLibre map's WebGL context. */
export class DeckPoints {
  private current: Overlay | null = null;
  private positions = new Float64Array();
  /** Takes the text of the points out of the map's tooltip */
  private forget: (() => void) | undefined;
  /** The latest pick, until the map draws another frame: the tooltip and the toggles ask for the same pixel */
  private picked: { x: number; y: number; index: number | null } | null = null;

  constructor(
    readonly map: MapLibreMap,
    readonly id: string,
  ) {
    map.on("render", () => (this.picked = null));
  }

  private shared(): Shared {
    const found = shared.get(this.map);
    if (found) return found;
    const overlay = import("@deck.gl/mapbox").then(({ MapboxOverlay }) => {
      withTransform(this.map);
      const o = new MapboxOverlay({
        interleaved: true,
        layers: [],
        // deck.gl shares the map's canvas and sets its cursor on every frame: keep the one the map's toggles set.
        getCursor: () => this.map.getCanvas().style.cursor,
      });
      this.map.addControl(o as unknown as IControl);
      return o as unknown as Overlay;
    });
    const made: Shared = { overlay, layers: new Map() };
    shared.set(this.map, made);
    return made;
  }

  private static layersOf(s: Shared): unknown[] {
    return [...s.layers.values()].filter((l) => l !== null);
  }

  async draw(table: ArrowTable, layer: DotLayer, { index = 0, locale, tone, colors = mapColors(tone) }: { index?: number; locale?: string; tone?: Tone; colors?: MapColors }): Promise<{ layers: AddedMapLayer[]; remove: () => void }> {
    const s = this.shared();
    const [overlay, { ScatterplotLayer }, { Popup }] = await Promise.all([s.overlay, import("@deck.gl/layers"), loadMaplibre()]);
    this.current = overlay;
    const n = table.numRows;
    const [lng, lat] = [table.getChild(layer.longitude)?.toArray() ?? [], table.getChild(layer.latitude)?.toArray() ?? []];
    const positions = new Float64Array(n * 2);
    // ScatterplotLayer expects a single XY attribute. Pack the two columns directly into its binary input.
    for (let i = 0; i < n; i++) {
      positions[i * 2] = Number(lng[i]);
      positions[i * 2 + 1] = Number(lat[i]);
    }
    // Colors are found for each value once, not for each point.
    const options = colorOptions(layer, colors, colors.ramp, index, locale);
    const { fixed } = options;
    const values = layer.color ? (table.getChild(layer.color)?.toArray() ?? []) : [];
    const distinct = [...new Set(Array.from(values))];
    const scaled = colorScale(
      distinct.map((v) => ({ v })),
      layer.color ? "v" : undefined,
      () => true,
      options,
    );
    const colorOf = new Map(distinct.map((v, i) => [v, rgba(scaled.colors[i], layer.opacity ?? 0.9)]));
    const fill = layer.color ? new Uint8Array(n * 4) : null;
    const plain = rgba(fixed, layer.opacity ?? 0.9);
    if (fill) for (let i = 0; i < n; i++) fill.set(colorOf.get(values[i]) ?? plain, i * 4);
    const shown = [layer.label, ...(layer.popup ?? [])].filter((c): c is string => typeof c === "string").map((c) => [c, table.getChild(c)] as const);
    // An empty cell has no line.
    const linesOf = (i: number): string =>
      shown.flatMap(([c, col]) => {
        const text = textOf(col?.at(i));
        return text === "" ? [] : [c === layer.label ? text : `${c}: ${text}`];
      }).join("\n");
    this.positions = positions;
    s.layers.set(
      this.id,
      new ScatterplotLayer({
        id: this.id,
        beforeId: drawnOver(this.map),
        data: {
          length: n,
          attributes: {
            getPosition: { value: positions, size: 2 },
            ...(fill && { getFillColor: { value: fill, size: 4, normalized: true } }),
          },
        },
        ...(fill ? {} : { getFillColor: plain }),
        radiusUnits: "pixels",
        getRadius: 3,
        radiusMinPixels: 1,
        stroked: false,
        pickable: true,
      }),
    );
    overlay.setProps({ layers: DeckPoints.layersOf(s) });
    // Shown in the map's one tooltip, as the text of the layers MapLibre draws.
    this.forget?.();
    this.forget = shown.length === 0 ? undefined : mapTooltip(this.map, Popup, tone).add((point) => {
      const i = this.pickIndex(point);
      return i === null ? [] : [linesOf(i)].filter(Boolean);
    });
    const legend = scaled.legend && { ...scaled.legend, column: layer.color ?? "" };
    const entry: AddedMapLayer = { id: this.id, name: layer.name, kind: "point", color: fixed, legend: layer.legend === false ? null : legend, error: null };
    return { layers: [entry], remove: () => this.clear() };
  }

  clear(): void {
    const s = shared.get(this.map);
    if (!s?.layers.has(this.id)) return;
    // The entry stays, so that the layer keeps its place among the others when it is drawn again.
    s.layers.set(this.id, null);
    this.forget?.();
    this.forget = undefined;
    void s.overlay.then((o) => o.setProps({ layers: DeckPoints.layersOf(s) }));
  }

  /** The position of the point under the pixel, if any */
  pick(point: { x: number; y: number }): [number, number] | null {
    const i = this.pickIndex(point);
    return i === null ? null : [this.positions[i * 2], this.positions[i * 2 + 1]];
  }

  /** The row index of the point under the pixel, if any */
  pickIndex(point: { x: number; y: number }): number | null {
    const { x, y } = point;
    if (this.picked?.x !== x || this.picked.y !== y) this.picked = { x, y, index: this.current?.pickObject({ x, y, radius: 4, layerIds: [this.id] })?.index ?? null };
    return this.picked.index;
  }
}

// The map component of a Mosaic spec: {"map": [mark, interactor, mark, ...], ...attributes}, written like a plot.
// Each mark is a MosaicClient that draws one layer on a shared MapLibre map with addMapLayers.
import { clauseIntervals, clausePoint, clausePoints, MosaicClient, Param, Selection } from "@uwdata/mosaic-core";
import { type FilterExpr, column, count, max, min, Query, verbatim, type ExprNode } from "@uwdata/mosaic-sql";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { DRAW_TOOLS, drawRegion, type DrawTool, isDrawingAt } from "./draw.js";
import { insideSql, quote } from "./region.js";
import { addMapLayers, areaCode, boundarySource, legendElement, linkCss, loadMaplibre, loadStyle, mapStyleUrl, styleLegends, type AddedMapLayer, type AreaLevel, type Basemap, type MapLayer } from "./layers.js";
import type { MapColors } from "./palette.js";
import type { Tone } from "./tone.js";
import type { Palette } from "./palette.js";
import { arrowGeometry } from "./arrow.js";
import { DeckPoints, gridRows, meshOf, type ArrowTable, type DotLayer } from "./points.js";
import { wholeState } from "../mosaic/whole.js";
import { channel, writeParams } from "../mosaic/channel.js";

type Value = string | number | boolean | null | Record<string, unknown> | unknown[];

/** A mark of the map. Values written "$name" are Params or Selections of the document. */
export type MapMark = {
  mark: "area" | "dot" | "geo" | "arrow" | "grid";
  /** A table of the document, or the rows themselves, as in Plot's marks. Rows are drawn as they are, with no SQL: `filter` and aggregates do not apply to them. */
  data: { from: string; filterBy?: string | Selection } | Record<string, unknown>[];
  /** area: the level of the area codes and their column */
  area?: AreaLevel;
  code?: string;
  /** dot and grid: the latitude and longitude columns */
  latitude?: string;
  longitude?: string;
  /** dot: drawn from this zoom on, with only the points in view queried */
  minZoom?: number;
  /** grid: drawn below this zoom. The grid counts the points in view in squares of Japan's grid square codes. */
  maxZoom?: number;
  /** geo: a column of GeoJSON text or objects */
  geometry?: string;
  /** arrow: the longitude and latitude columns of where it starts (x1, y1) and ends (x2, y2), as in Plot's arrow */
  x1?: string;
  y1?: string;
  x2?: string;
  y2?: string;
  /** A column, or one aggregate such as {"median": "price"} or {"sql": "sum(a) / sum(b)"} */
  fill?: string | Record<string, string | null>;
  opacity?: number;
  label?: string;
  popup?: string[];
  name?: string;
  colorScale?: "linear" | "log" | "categorical" | "diverging" | "threshold";
  colorScheme?: Palette;
  /** The categories in the order of their colors, the two ends (or the low end, the middle and the high end) of the numbers, or the cuts of a "threshold" scale */
  colorDomain?: (string | number | boolean)[];
  /** The colors, as #rrggbb or by role ("var(--queria-main)"). A mark without `fill` takes the last. */
  colorRange?: string[];
  /** The color of rows without a value, shown in the legend */
  colorUnknown?: string;
  ends?: [string, string];
  legend?: boolean;
  visible?: boolean;
  /** An SQL condition the rows must meet, besides the selection */
  filter?: string;
  [key: string]: Value | Selection | undefined;
};

/**
 * An interactor. `toggle` acts on the mark before it: it selects the area or point clicked, and clears it on a second
 * click; with `columns`, it selects the clicked row's values of those columns, which a "geo" mark needs (an "area" mark always selects by its `code`). `click` puts the point clicked into the Params `latitude` and `longitude`, and shows it as a marker that can be dragged;
 * with `radius` (meters, a number or a Param), a circle around it. With `as` and `columns` (the latitude and longitude
 * columns), the rows inside the circle are selected. With `search` (the name of a function of `functions`), a search
 * box finds places: the function gets {q} and returns rows of `label`, `latitude` and `longitude`. `extent` selects the rows in
 * view, by `columns` (the latitude and longitude columns) or the latitude and longitude columns of the first mark that has them.
 * `draw` puts tools on the map that draw a region (`tools`: "freehand" and "polygon"), and selects the rows inside it by the same columns.
 */
export type MapInteractor =
  | { select: "toggle"; as: string | Selection; columns?: string[] }
  | { select: "extent"; as: string | Selection; columns?: [string, string] }
  | { select: "draw"; as: string | Selection; columns?: [string, string]; tools?: DrawTool[] }
  | { select: "click"; latitude: string; longitude: string; radius?: number | string; as?: string | Selection; columns?: [string, string]; search?: string };

/** A function a search box calls: rows of `label`, `latitude` and `longitude` for the words typed, near the map's center (`latitude`, `longitude`) */
export type SearchFn = {
  run: (args: { q: string; latitude?: number; longitude?: number }, ctx: { query: (sql: string) => Promise<ArrowTable> }) => Promise<readonly Record<string, unknown>[]>;
};

export type MapOptions = {
  entries: (MapMark | MapInteractor)[];
  height?: number;
  latitude?: number;
  longitude?: number;
  zoom?: number;
  /** The map under the data. By default `minimal` under colored areas, shapes or squares, and `standard` otherwise. */
  basemap?: Basemap;
  /** Layers of maps.queria.io between the base map and the marks, from the bottom: tables of Queria, or parts of the base map (road, railway, building, landmark) */
  layers?: readonly string[];
};

/** The base map of a map that names none. Roads and stations would hide the colors of areas. */
export const defaultBasemap = (entries: MapOptions["entries"]): Basemap => {
  const marks = entries.flatMap((e) => ("mark" in e && e.visible !== false ? [e] : []));
  const covers = (m: MapMark): boolean => m.mark === "area" || m.mark === "grid" || (m.mark === "geo" && m.fill !== undefined);
  return marks.some(covers) ? "minimal" : "standard";
};

/** How a map finds the document's Params and Selections, and how it looks. */
export type MapContext = {
  params: Map<string, Param<unknown> | Selection>;
  tone: Tone;
  /** The colors of the layers, instead of the standard ones for the tone */
  colors?: MapColors;
  locale?: string;
  cooperativeGestures?: boolean;
  /** Called with the reason when the layers of a map cannot be shown */
  onError?: (error: unknown) => void;
  /** The API key for maps.queria.io */
  mapKey?: string;
  /** Prefer the compact background for point-only maps without an explicit basemap or overlays. */
  preferLiteBasemap?: boolean;
  /** Maps made so far, removed when the document is finalized */
  maps?: MapLibreMap[];
  /** The document is finalized: a map whose style is still loading is not made, as nothing would remove it. */
  finalized?: boolean;
  /** Work still running: maps loading before their layers connect, and layers drawing. settled() waits for it. */
  pending?: Set<Promise<unknown>>;
  /** The functions a search box calls, by name */
  functions?: Readonly<Record<string, SearchFn>>;
};

/** Keep explicit backgrounds and maps that need other sources on their existing style. */
export const loadMapStyle = async (ctx: MapContext, options: MapOptions) => {
  const { entries, layers, basemap } = options;
  const { tone, mapKey } = ctx;
  if (ctx.preferLiteBasemap && !basemap && !layers?.length) {
    const visible = entries.filter((e): e is MapMark => "mark" in e && e.visible !== false);
    if (visible.length && visible.every((m) => m.mark === "dot")) {
      const url = new URL(mapStyleUrl(tone, mapKey));
      url.pathname = `/v1/styles/mcp-${tone}.json`;
      try {
        const style = await loadStyle(() => url.href);
        if (style.version === 8 && style.sources?.protomaps && Array.isArray(style.layers) && style.layers.length) return style;
      } catch {
        // The style may not be deployed yet. The usual loader reports any failure of the fallback.
      }
    }
  }
  return loadStyle((names) => mapStyleUrl(tone, mapKey, { basemap: basemap ?? defaultBasemap(entries), layers: names }), layers, ctx.onError);
};

/** Keep a promise in the context's pending work until it ends */
const track = <T,>(ctx: MapContext, p: Promise<T>): Promise<T> => {
  const kept = p.finally(() => ctx.pending?.delete(kept));
  ctx.pending?.add(kept);
  return p;
};

/** The name of a channel's column in the rows: the column, or for an aggregate the column it reads. */
const channelName = (v: MapMark["fill"]): string | undefined => {
  if (typeof v === "string") return v;
  if (v === undefined || v === null) return undefined;
  const [[fn, arg]] = Object.entries(v);
  return fn === "count" ? "count" : fn === "sql" ? "value" : String(arg);
};

const SCALES = { linear: "linear", log: "log", categorical: "category", diverging: "diverging", threshold: "threshold" } as const;

/** Find a Param or Selection by "$name", creating it when the document does not declare it. */
const resolve = <T extends Param<unknown> | Selection>(ctx: MapContext, ref: string | T | undefined, make: () => T): T | undefined => {
  if (ref === undefined) return undefined;
  if (typeof ref !== "string") return ref;
  const name = ref.replace(/^\$/, "");
  const found = ctx.params.get(name);
  if (found) return found as T;
  const made = make();
  ctx.params.set(name, made);
  return made;
};

/** The maps drawn, by their element, for their images */
const views = new WeakMap<HTMLElement, MapView>();

/** The MapLibre map of a map element, once its style has loaded, and what its legend shows */
export const mapOf = async (el: HTMLElement): Promise<{ map: MapLibreMap; entries: AddedMapLayer[]; tone: Tone; locale?: string } | null> => {
  const view = views.get(el);
  if (!view) return null;
  const map = await view.ready;
  // Read when asked: the layers draw after the style loads, so the legend grows after this resolves.
  return {
    map,
    get entries() {
      return view.entries();
    },
    tone: view.ctx.tone,
    locale: view.ctx.locale,
  };
};

/** The width in pixels under which the legend of a map starts folded */
const NARROW_MAP = 480;

/** Folds a legend under a button with `label`: its sections show while it is open. */
export const foldLegend = (legend: HTMLElement, label: string, open: boolean, onToggle: (open: boolean) => void): void => {
  const body = document.createElement("div");
  body.style.cssText = "flex-direction:column;gap:4px";
  body.append(...legend.childNodes);
  const button = Object.assign(document.createElement("button"), { type: "button" });
  button.style.cssText = "all:unset;cursor:pointer;font-weight:600";
  const show = (shown: boolean): void => {
    body.style.display = shown ? "flex" : "none";
    button.textContent = `${label} ${shown ? "▴" : "▾"}`;
    button.setAttribute("aria-expanded", String(shown));
  };
  button.onclick = () => {
    const next = body.style.display === "none";
    show(next);
    onToggle(next);
  };
  show(open);
  legend.append(button, body);
};

/** The shared map: one MapLibre map, the legend of every layer, and the first fit to the rows. */
class MapView {
  readonly element: HTMLDivElement;
  readonly layers: LayerClient[] = [];
  readonly ready: Promise<MapLibreMap>;
  private legend: HTMLElement | null = null;
  private legendOpen = false;
  private fitted: boolean;
  /** Whether a search box is over the top left corner, where the legend then gives way to the bottom left */
  searched = false;
  /** The map once its style has loaded */
  current: MapLibreMap | null = null;

  constructor(
    readonly options: MapOptions,
    readonly ctx: MapContext,
  ) {
    this.element = Object.assign(document.createElement("div"), { className: "queria-map" });
    views.set(this.element, this);
    this.element.style.cssText = `position:relative;width:100%;height:${options.height ? `${options.height}px` : "var(--queria-map-height,400px)"}`;
    this.fitted = options.latitude !== undefined && options.longitude !== undefined;
    this.ready = this.start();
  }

  private async start(): Promise<MapLibreMap> {
    const { latitude = 37, longitude = 137, zoom = this.fitted ? 10 : 4 } = this.options;
    const [maplibregl, style] = await Promise.all([
      loadMaplibre(),
      loadMapStyle(this.ctx, this.options),
    ]);
    linkCss(maplibregl.getVersion());
    if (this.ctx.finalized) return new Promise(() => undefined);
    const map = new maplibregl.Map({
      container: this.element,
      style,
      center: [longitude, latitude],
      zoom,
      cooperativeGestures: this.ctx.cooperativeGestures ?? false,
    });
    this.ctx.maps?.push(map);
    // Start the chunks while the style loads. draw() still reports any import failure.
    if (this.options.entries.some((e) => "mark" in e && e.mark === "dot" && e.visible !== false)) {
      void Promise.all([import("@deck.gl/mapbox"), import("@deck.gl/layers")]).catch(() => undefined);
    }
    new ResizeObserver(() => map.resize()).observe(this.element);
    await new Promise<void>((done) => map.once("style.load", () => done()));
    map.resize();
    this.current = map;
    return map;
  }

  fitPoints(table: ArrowTable, latitude: string, longitude: string): void {
    if (!this.fitted) this.fit(boundsOf(table, latitude, longitude));
  }

  /** The bounds in view, west, south, east, north */
  bounds(): [number, number, number, number] | null {
    const b = this.current?.getBounds();
    return b ? [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] : null;
  }

  zoom(): number {
    return this.current?.getZoom() ?? 4;
  }

  /** What the legend shows */
  entries(): AddedMapLayer[] {
    return [...this.layers.flatMap((l) => l.legend()), ...styleLegends(this.current?.getStyle().metadata, this.ctx.locale)];
  }

  drawLegend(): void {
    this.legend?.remove();
    const entries = this.entries();
    this.legend = legendElement(entries, this.ctx.tone, { locale: this.ctx.locale, corner: this.searched ? "bottom-left" : "top-left" });
    if (!this.legend) return;
    // On a narrow map the legend would cover the map, so it starts folded and opens when its title is pressed.
    if (this.element.clientWidth > 0 && this.element.clientWidth < NARROW_MAP) foldLegend(this.legend, this.ctx.locale?.startsWith("ja") ? "凡例" : "Legend", this.legendOpen, (open) => (this.legendOpen = open));
    this.element.appendChild(this.legend);
  }

  /**
   * Fit the map to the rows once, unless the spec sets the center. `now` fits a map that is ready at once. `minZoom`
   * keeps the camera at a zoom the rows are drawn at, such as that of the boundary tiles of their areas: cities have no
   * tiles below zoom 4, where all of Japan fits a map narrower than about 1,000 pixels.
   */
  fit(bounds: [number, number, number, number] | null, now = false, minZoom = 0): void {
    if (this.fitted || !bounds) return;
    this.fitted = true;
    const go = (m: MapLibreMap) => {
      const camera = m.cameraForBounds(bounds, { padding: 24, maxZoom: 14 });
      if (camera) m.jumpTo({ ...camera, zoom: Math.max(camera.zoom ?? minZoom, minZoom) });
    };
    if (now && this.current) go(this.current);
    else void this.ready.then(go);
  }
}

class LayerClient extends MosaicClient {
  readonly id: string;
  /** Set by a toggle, and called once the rows are drawn again, such as after another selection filtered them */
  redrawn?: () => void;
  added: { layers: AddedMapLayer[]; remove: () => void; bounds?: [number, number, number, number] | null } | null = null;
  /** Area codes of the boundary tiles back to the values of the code column, for the selection. */
  byTile = new Map<string, unknown>();
  /** The colors' domain, from the first result, so that a value keeps its color while the rows are filtered. */
  domain: unknown[] | undefined;
  /** The rows drawn, for the selection of a clicked point */
  rows: Record<string, unknown>[] = [];
  /** The columns a toggle after the mark selects: the query reads them too, so the rows drawn have them. */
  keys: string[] = [];
  /** The result deck.gl drew, for the values of a clicked dot */
  private points: ArrowTable | null = null;
  private deck: DeckPoints | null = null;
  /** The last result of a whole behind a part, which draws only while a click filters the part */
  private behind: ArrowTable | null = null;
  /** Whether the last result had no rows */
  private empty = false;
  /** Results are drawn one after another, and a result that a newer one replaces is not drawn. */
  private drawing: Promise<void> = Promise.resolve();
  private latest = 0;
  private watched = new Set<Param<unknown>>();

  constructor(
    readonly view: MapView,
    readonly index: number,
    readonly mark: MapMark,
  ) {
    super(Array.isArray(mark.data) ? undefined : resolve(view.ctx, mark.data.filterBy, () => Selection.intersect()));
    this.id = `queria-map-${index}`;
  }

  /** The place among the marks the document wrote, which picks the colors. A whole has the colors of its part. */
  get order(): number {
    const { layers } = this.view;
    const part = wholeState(this, layers)?.part;
    const written = layers.filter((l) => !wholeState(l, layers));
    return written.findIndex((l) => (part ? l.filterBy === part : l === this));
  }

  /** The SQL with the Params it names written in. A change of one of them queries again. */
  private params = (sql: string): string => writeParams(sql, this.view.ctx.params, this.watched, () => this.requestUpdate());

  /** The table the mark queries */
  get from(): string {
    const { data } = this.mark;
    if (Array.isArray(data)) throw new Error("A mark of rows has no table to query");
    return data.from;
  }

  /** The grid and the dots with a minZoom query the rows in view, again whenever the map moves. */
  get inView(): boolean {
    return !Array.isArray(this.mark.data) && (this.mark.mark === "grid" || (this.mark.mark === "dot" && this.mark.minZoom !== undefined));
  }

  async prepare(): Promise<void> {
    if (!this.coordinator) return;
    const m = this.mark;
    wholeState(this, this.view.layers)?.part.addEventListener("value", () => {
      if (this.behind) this.queryResult(this.behind);
    });
    const name = channelName(m.fill);
    // The colors' domain comes from the rows before any selection, which may already have a value, filters them. Marks
    // that query the rows in view read every value of the column instead.
    if (name !== undefined && m.mark !== "grid" && (!this.inView || typeof m.fill === "string")) {
      // A mark the query cannot be made for reports it when it queries: the domain then comes from the first result.
      try {
        const q = this.inView ? Query.from(this.from).select({ [name]: column(name) }).distinct() : this.query([]);
        this.domain = domainOf(Array.from((await this.coordinator.query(q)).getChild(name)?.toArray() ?? []));
      } catch {
        this.domain = undefined;
      }
    }
    if (!this.inView) return;
    const { latitude, longitude } = m as MapMark & { latitude: string; longitude: string };
    // The camera is fitted to every point first, since what is queried follows it.
    const q = Query.from(this.from).select({ w: min(longitude), s: min(latitude), e: max(longitude), n: max(latitude) });
    const [r] = (await this.coordinator.query(q)).toArray() as { w: number | null; s: number; e: number; n: number }[];
    const map = await this.view.ready;
    if (r && r.w !== null) this.view.fit([r.w, r.s, r.e, r.n], true);
    map.on("moveend", () => this.requestUpdate());
  }

  query(filter: FilterExpr | null = []): Query {
    const m = this.mark;
    const where = [filter ?? [], ...(m.filter ? [verbatim(this.params(m.filter))] : [])].flat() as ExprNode[];
    const fill = channel(m.fill, this.params);
    const fillName = channelName(m.fill);
    const extra = [m.label, ...(m.popup ?? [])].filter((c): c is string => typeof c === "string");
    if (m.mark === "area") {
      if (!m.code || !m.area) throw new Error('An "area" mark needs "area" and "code"');
      return Query.from(this.from)
        .select({
          [m.code]: column(m.code),
          ...(fill && fillName && { [fillName]: fill.aggregate ? fill.expr : max(fillName) }),
          ...Object.fromEntries(extra.map((c) => [c, max(c)])),
        })
        .where(where)
        .groupby(m.code);
    }
    const plain = Object.fromEntries([...(fillName && fill && !fill.aggregate ? [fillName] : []), ...extra, ...this.keys].map((c) => [c, column(c)]));
    if (m.mark === "arrow") {
      const ends = [m.x1, m.y1, m.x2, m.y2];
      if (!ends.every((c): c is string => typeof c === "string")) throw new Error('An "arrow" mark needs "x1", "y1", "x2" and "y2"');
      return Query.from(this.from).select({ ...Object.fromEntries(ends.map((c) => [c, column(c)])), ...plain }).where(where);
    }
    if (m.mark === "geo") {
      if (!m.geometry) throw new Error('A "geo" mark needs "geometry"');
      return Query.from(this.from).select({ [m.geometry]: column(m.geometry), ...plain }).where(where);
    }
    if (!m.latitude || !m.longitude) throw new Error(`A "${m.mark}" mark needs "latitude" and "longitude"`);
    const zoom = this.view.zoom();
    const bounds = this.inView ? this.view.bounds() : null;
    // Outside its zooms, a mark queries no rows and draws nothing.
    const shown = m.mark === "grid" ? zoom < (m.maxZoom ?? Infinity) : zoom >= (m.minZoom ?? -Infinity);
    const inView = [
      ...(bounds ? [verbatim(`${quote(m.longitude)} BETWEEN ${bounds[0]} AND ${bounds[2]} AND ${quote(m.latitude)} BETWEEN ${bounds[1]} AND ${bounds[3]}`)] : []),
      ...(shown ? [] : [verbatim("false")]),
    ];
    if (m.mark === "grid") {
      const [dy, dx] = meshOf(zoom);
      return Query.from(this.from)
        .select({ iy: verbatim(`floor(${quote(m.latitude)} / ${dy})`), ix: verbatim(`floor(${quote(m.longitude)} / ${dx})`), count: count(), dy: verbatim(String(dy)), dx: verbatim(String(dx)) })
        .where([...where, ...inView])
        .groupby("iy", "ix");
    }
    return Query.from(this.from)
      .select({ [m.latitude]: column(m.latitude), [m.longitude]: column(m.longitude), ...plain })
      .where([...where, ...inView]);
  }

  layer(): MapLayer {
    const m = this.mark;
    const common = {
      ...(m.fill !== undefined && { color: channelName(m.fill) }),
      ...(m.label && { label: m.label }),
      ...(m.popup && { popup: m.popup }),
      ...(m.name && { name: m.name }),
      ...(m.opacity !== undefined && { opacity: m.opacity }),
      ...(m.colorScale && { scale: SCALES[m.colorScale] }),
      ...(m.colorScheme && { palette: m.colorScheme }),
      ...(m.colorDomain && { colorDomain: m.colorDomain }),
      ...(m.colorRange && { colorRange: m.colorRange }),
      ...(m.colorUnknown && { colorUnknown: m.colorUnknown }),
      ...(m.ends && { ends: m.ends }),
      ...(m.legend === false && { legend: false }),
      ...(this.domain && { domain: this.domain }),
    };
    if (m.mark === "area") return { area: m.area as AreaLevel, code: m.code as string, ...common };
    if (m.mark === "geo") return { geometry: m.geometry as string, ...common };
    if (m.mark === "arrow") return { geometry: ARROW, ...common };
    return { latitude: m.latitude as string, longitude: m.longitude as string, ...common };
  }

  queryResult(data: unknown): this {
    const table = data as ArrowTable;
    const n = ++this.latest;
    this.drawing = track(
      this.view.ctx,
      this.drawing.then(() => (n === this.latest ? this.draw(table) : undefined)).catch((e: unknown) => void this.queryError(e)),
    );
    return this;
  }

  queryError(error: unknown): this {
    console.error(error);
    return this;
  }

  private async draw(table: ArrowTable): Promise<void> {
    const map = await this.view.ready;
    const m = this.mark;
    if (this.view.ctx.finalized) return;
    const whole = wholeState(this, this.view.layers);
    // A replacement dot layer with the same id lets deck.gl retain its GPU state.
    if (m.mark !== "dot" || whole) this.added?.remove();
    if (whole) {
      this.added = null;
      this.behind = table;
      if (!whole.filtered) return;
    }
    // The whole goes under its part, which may be drawn already.
    const front = whole && this.view.layers.find((l) => l.filterBy === whole.part)?.id;
    const under = front && map.getLayer(front) ? { fill: front, point: front } : undefined;
    this.empty = table.numRows === 0;
    if (m.mark === "dot") {
      // Dots go to deck.gl as the Arrow columns: no row objects, so hundreds of thousands draw in a fraction of a second.
      const name = channelName(m.fill);
      if (this.domain === undefined && name !== undefined && table.numRows > 0) this.domain = domainOf(Array.from(table.getChild(name)?.toArray() ?? []));
      this.deck ??= new DeckPoints(map, this.id);
      this.added = await this.deck.draw(table, this.layer() as DotLayer, { index: this.order, locale: this.view.ctx.locale, tone: this.view.ctx.tone, colors: this.view.ctx.colors });
      // Set once deck.gl draws the table: until then, a picked index is of the points drawn before.
      this.points = table;
      this.view.drawLegend();
      if (!this.inView) this.view.fitPoints(table, m.latitude as string, m.longitude as string);
      return;
    }
    let rows = table.toArray();
    const grid = m.mark === "grid";
    let layer: MapLayer = this.layer();
    if (grid) {
      // The squares are the size the query counted in: the map may have zoomed to another level since.
      rows = gridRows(rows, rows.length > 0 ? [Number(rows[0].dy), Number(rows[0].dx)] : meshOf(this.view.zoom()));
      const ja = this.view.ctx.locale?.startsWith("ja") ?? false;
      const name = ja ? "件数" : "Count";
      rows = rows.map((r) => ({ ...r, [name]: r.count }));
      layer = { geometry: "geometry", color: name, name: m.name ?? name, scale: "log", popup: [name] };
    } else {
      if (m.mark === "arrow") {
        const [x1, y1, x2, y2] = [m.x1, m.y1, m.x2, m.y2] as string[];
        rows = rows.map((r) => ({ ...r, [ARROW]: arrowGeometry(Number(r[x1]), Number(r[y1]), Number(r[x2]), Number(r[y2])) }));
      }
      const name = channelName(m.fill);
      // The first result is the unfiltered one: keep its values as the colors' domain.
      if (this.domain === undefined && name !== undefined && rows.length > 0) this.domain = domainOf(rows.map((r) => r[name]));
      layer = this.layer();
    }
    if (m.mark === "area") this.byTile = new Map(rows.map((r) => [areaCode(m.area as AreaLevel, r[m.code as string]) ?? "", r[m.code as string]]));
    this.rows = rows;
    this.added = await addMapLayers(map, [{ layer, rows, id: this.id, index: this.order }], { below: under, locale: this.view.ctx.locale, tone: this.view.ctx.tone, colors: this.view.ctx.colors });
    this.redrawn?.();
    this.view.drawLegend();
    // Areas are drawn from the boundary tiles, which have no tiles below their source's minzoom.
    const minZoom = m.mark === "area" ? (map.getSource(boundarySource(m.area as AreaLevel))?.minzoom ?? 0) : 0;
    if (!grid) this.view.fit(this.added.bounds ?? null, false, minZoom);
  }

  /** The position of the point drawn by deck.gl under the pixel, if any */
  pick(point: { x: number; y: number }): [number, number] | null {
    return this.deck?.pick(point) ?? null;
  }

  /** The values of `columns` in the row of the point drawn by deck.gl under the pixel, if any */
  pickValues(point: { x: number; y: number }, columns: string[]): unknown[] | null {
    const i = this.deck?.pickIndex(point) ?? null;
    const table = this.points;
    return i === null || !table ? null : columns.map((c) => table.getChild(c)?.at(i));
  }

  legend(): AddedMapLayer[] {
    // A mark outside its zooms has no rows, and no legend.
    return this.empty ? [] : (this.added?.layers ?? []);
  }
}

/** The column the arrows' geometry is drawn from */
const ARROW = "__arrow";

/** Categories in order of first appearance, or every number, sorted: the scale reads their median. */
const domainOf = (all: unknown[]): unknown[] => {
  const values = all.filter((v) => v !== null && v !== undefined);
  if (values.length > 0 && values.every((v) => typeof v === "number" || typeof v === "bigint")) return values.map(Number).sort((a, b) => a - b);
  return [...new Set(values.map(String))];
};

/** The bounds of the points, for the first fit */
const boundsOf = (table: ArrowTable, latCol: string, lngCol: string): [number, number, number, number] | null => {
  const [xs, ys] = [table.getChild(lngCol)?.toArray() ?? [], table.getChild(latCol)?.toArray() ?? []];
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < xs.length; i++) {
    const [x, y] = [Number(xs[i]), Number(ys[i])];
    if (!Number.isFinite(x) || !Number.isFinite(y) || xs[i] === null || ys[i] === null) continue;
    [w, s, e, n] = [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)];
  }
  return w <= e ? [w, s, e, n] : null;
};

/** Rows read like a query's result */
export const rowsTable = (rows: Record<string, unknown>[]): ArrowTable => ({
  numRows: rows.length,
  toArray: () => rows,
  getChild: (name) => ({ toArray: () => rows.map((r) => r[name]), at: (i) => rows[i]?.[name] }),
});

/** A row's geometry (GeoJSON, as text or an object) to outline, or nothing */
export const shapeOf = (geometry: unknown): GeoJSON.FeatureCollection => {
  if (geometry === null || geometry === undefined) return { type: "FeatureCollection", features: [] };
  const shape = (typeof geometry === "string" ? JSON.parse(geometry) : geometry) as GeoJSON.Geometry;
  return { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: shape }] };
};

/** The values of a clicked row, to tell whether another row has the same */
const keyOf = (values: readonly unknown[]): string => JSON.stringify(values, (_, x: unknown) => (typeof x === "bigint" ? x.toString() : x));

/** The marks under the pointer that a toggle can select, by map */
const hovering = new WeakMap<MapLibreMap, Set<string>>();

/** Toggle the area or point clicked in the selection. The selected area or geometry is outlined in purple. */
const toggle = async (client: LayerClient, selection: Selection, columns?: string[]): Promise<void> => {
  const m = client.mark;
  // The squares of a grid are counts, not rows: there is no row to select.
  if (m.mark === "grid") throw new Error('A "toggle" cannot follow a "grid" mark');
  if (m.mark !== "area" && !columns && (!m.latitude || !m.longitude)) throw new Error(`A "toggle" after a "${m.mark}" mark needs "columns"`);
  const map = await client.view.ready;
  const outline = `${client.id}-selected`;
  if (m.mark === "area") {
    map.addLayer({
      id: outline,
      type: "line",
      source: boundarySource(m.area as AreaLevel),
      "source-layer": m.area as AreaLevel,
      filter: ["==", ["get", "code"], ""],
      paint: { "line-color": "#7846be", "line-width": 3 },
    });
  }
  // The row's own shape, in a source of its own.
  if (m.mark === "geo") {
    map.addSource(outline, { type: "geojson", data: shapeOf(undefined) });
    map.addLayer({ id: outline, type: "line", source: outline, layout: { "line-join": "round" }, paint: { "line-color": "#7846be", "line-width": 3 } });
  }
  const nameOf = (row?: Record<string, unknown>): string | undefined => (m.label !== undefined && row?.[m.label] ? String(row[m.label]) : undefined);
  const drawShape = (row?: Record<string, unknown>): void => {
    if (m.mark === "geo") map.getSource<GeoJSONSource>(outline)?.setData(shapeOf(row?.[m.geometry as string]));
  };
  let selected: string | null = null;
  let label: string | undefined;
  // The mark is not filtered by its own click in a crossfilter selection.
  const clients = new Set([client]);
  // Selection.reset() clears what was clicked, such as when a page closes what it showed for it.
  const source = {
    // The name of the area or the row, where the mark has one
    describe: () => label,
    reset: () => {
      selected = null;
      if (m.mark === "area") map.setFilter(outline, ["==", ["get", "code"], ""]);
      drawShape();
    },
  };
  client.redrawn = () => {
    if (m.mark !== "geo" || !columns) return;
    // The rows drawn again go over the outline.
    map.moveLayer(outline);
    // A row that another selection filtered out is no longer on the map to be clicked again: it is let go.
    if (selected === null || client.rows.some((r) => keyOf(columns.map((c) => r[c])) === selected)) return;
    source.reset();
    selection.update(clausePoints(columns, null, { source, clients }));
  };
  // A "geo" mark draws lines and arrowheads in layers of their own: a click on them selects the row too.
  const featureAt = (point: { x: number; y: number }) => {
    const layers = [client.id, `${client.id}-line`, `${client.id}-head`, `${client.id}-point`].filter((id) => map.getLayer(id));
    return layers.length ? map.queryRenderedFeatures([point.x, point.y], { layers })[0] : undefined;
  };
  // What can be clicked shows the pointer. Each toggle of the map reports its own mark, so one does not clear another's.
  const hovered = hovering.get(map) ?? new Set<string>();
  hovering.set(map, hovered);
  // Looked up once a frame, however often the mouse moves: picking deck.gl's points reads back from the GPU.
  let moved: { point: { x: number; y: number }; buttons: number } | null = null;
  map.on("mousemove", (e) => {
    if (isDrawingAt(map, e.lngLat)) return;
    const first = moved === null;
    moved = { point: e.point, buttons: e.originalEvent.buttons };
    if (!first) return;
    requestAnimationFrame(() => {
      const at = moved;
      moved = null;
      if (!at) return;
      if (featureAt(at.point) || client.pick(at.point)) hovered.add(client.id);
      else hovered.delete(client.id);
      // While the map is dragged, MapLibre's own cursor shows.
      map.getCanvas().style.cursor = hovered.size > 0 && at.buttons === 0 ? "pointer" : "";
    });
  });
  map.on("click", (e) => {
    if (isDrawingAt(map, e.lngLat)) return;
    const f = featureAt(e.point);
    // Picked once: picking deck.gl's points reads back from the GPU.
    const picked = client.pick(e.point);
    // A click that hits nothing of this mark, while it has nothing selected, leaves the selection to the other toggles.
    if (!f && selected === null && !picked) return;
    if (m.mark === "area") {
      const tile = f ? String(f.properties.code) : null;
      selected = tile === null || tile === selected ? null : tile;
      const code = selected === null ? undefined : client.byTile.get(selected);
      label = nameOf(client.rows.find((r) => code !== undefined && String(r[m.code as string]) === String(code)));
      map.setFilter(outline, ["==", ["get", "code"], selected ?? ""]);
      selection.update(clausePoint(m.code as string, selected === null ? undefined : client.byTile.get(selected), { source, clients }));
      return;
    }
    // The rendered feature's coordinates are rounded to the tile: the row's own values are what the SQL compares.
    const row = typeof f?.properties.row === "number" ? client.rows[f.properties.row] : undefined;
    const fields = columns ?? [m.latitude as string, m.longitude as string];
    const found = columns ? (row ? columns.map((c) => row[c]) : picked ? client.pickValues(e.point, columns) : null) : (picked ? [picked[1], picked[0]] : row ? [Number(row[m.latitude as string]), Number(row[m.longitude as string])] : null);
    // A row without one of the columns selects nothing: an undefined value would select the rows where it is NULL.
    const values = found && found.every((v) => v !== undefined) ? found : null;
    const key = values ? keyOf(values) : null;
    selected = key === null || key === selected ? null : key;
    drawShape(selected === null ? undefined : row);
    label = nameOf(row);
    selection.update(clausePoints(fields, selected === null || values === null ? null : [values], { source, clients }));
  });
};

/** A circle of `meters` around a point, as a polygon of 64 sides, in GeoJSON's [longitude, latitude] order */
export const circle = (latitude: number, longitude: number, meters: number): [number, number][] => {
  const dLat = meters / 111_320;
  const dLng = dLat / Math.cos((latitude * Math.PI) / 180);
  return Array.from({ length: 65 }, (_, i) => {
    const a = (i / 64) * 2 * Math.PI;
    return [longitude + dLng * Math.cos(a), latitude + dLat * Math.sin(a)];
  });
};

/** Meters per degree of latitude, and of longitude at the equator */
const METERS_PER_DEGREE = 111_320;

/** The SQL condition of the rows within `meters` of a point: a plane around the point, close enough for a trade area */
export const withinSql = ([latCol, lngCol]: [string, string], latitude: number, longitude: number, meters: number): string => {
  const kx = METERS_PER_DEGREE * Math.cos((latitude * Math.PI) / 180);
  return `power((${quote(lngCol)} - ${longitude}) * ${kx}, 2) + power((${quote(latCol)} - ${latitude}) * ${METERS_PER_DEGREE}, 2) <= ${meters * meters}`;
};

type Coordinator = { connect(c: MosaicClient): unknown; query(sql: string): Promise<ArrowTable> };

/** A search box over the map: the rows the function returns for the words typed, and the one picked goes to `pick`. */
const searchBox = (view: MapView, fn: SearchFn, coordinator: Coordinator, pick: (latitude: number, longitude: number) => void): void => {
  const ja = view.ctx.locale?.startsWith("ja") ?? false;
  const box = Object.assign(document.createElement("div"), { className: "queria-map-search" });
  box.style.cssText = "position:absolute;top:8px;left:8px;z-index:2;width:min(280px,calc(100% - 16px));font:13px sans-serif";
  // The colors of the box follow the tone of the map, as the legend does.
  const colors = view.ctx.tone === "dark" ? "background:#171717;color:#e5e5e5" : "background:#fff;color:#18181b";
  const input = Object.assign(document.createElement("input"), { type: "search", placeholder: ja ? "場所を検索" : "Search places" });
  input.style.cssText = `width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid ${view.ctx.tone === "dark" ? "#404040" : "#d4d4d8"};border-radius:6px;${colors}`;
  const list = Object.assign(document.createElement("ul"), { role: "listbox" });
  list.style.cssText = `margin:4px 0 0;padding:0;list-style:none;${colors};border-radius:6px;box-shadow:0 2px 6px rgb(0 0 0/.15);max-height:240px;overflow:auto`;
  box.append(input, list);
  view.element.append(box);
  view.searched = true;
  view.drawLegend();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;
  let map: MapLibreMap | undefined;
  view.ready.then((m) => (map = m)).catch(() => undefined);
  input.addEventListener("input", () => {
    clearTimeout(timer);
    const q = input.value.trim();
    timer = setTimeout(() => {
      const n = ++asked;
      if (!q) return list.replaceChildren();
      const center = map?.getCenter();
      fn.run({ q, latitude: center?.lat, longitude: center?.lng }, { query: (sql) => coordinator.query(sql) })
        .then((rows) => {
          if (n !== asked) return;
          const placed = rows.filter((r) => r.latitude !== null && r.longitude !== null && Number.isFinite(Number(r.latitude)) && Number.isFinite(Number(r.longitude)));
          list.replaceChildren(
            ...placed.slice(0, 10).map((r) => {
              const li = Object.assign(document.createElement("li"), { role: "option", textContent: String(r.label ?? "") });
              li.style.cssText = "padding:6px 8px;cursor:pointer";
              li.onclick = () => {
                // A search still waiting or running would open the list again over the place picked.
                clearTimeout(timer);
                asked++;
                list.replaceChildren();
                input.value = String(r.label ?? "");
                pick(Number(r.latitude), Number(r.longitude));
              };
              return li;
            }),
          );
        })
        .catch((e: unknown) => console.error(e));
    }, 250);
  });
};

/**
 * Put the point clicked, the marker dragged or the place found into the Params; draw the marker and the circle at
 * their values, and select the rows inside the circle.
 */
const click = async (view: MapView, e: Extract<MapInteractor, { select: "click" }>, coordinator: Coordinator): Promise<void> => {
  const { ctx } = view;
  const param = (ref: string | number | undefined) => (typeof ref === "string" ? resolve(ctx, ref, () => Param.value<unknown>(null)) : undefined);
  const [latitude, longitude, radius] = [param(e.latitude), param(e.longitude), param(e.radius)];
  if (!latitude || !longitude) return;
  const selection = e.columns ? resolve(ctx, e.as, () => Selection.intersect()) : undefined;
  const map = await view.ready;
  const maplibregl = await loadMaplibre();
  const marker = new maplibregl.Marker({ color: "#7846be", draggable: true });
  const id = `queria-click-${Math.random().toString(36).slice(2)}`;
  map.addSource(id, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id, type: "fill", source: id, paint: { "fill-color": "#7846be", "fill-opacity": 0.1 } });
  map.addLayer({ id: `${id}-line`, type: "line", source: id, paint: { "line-color": "#7846be", "line-width": 2 } });
  const meters = (): number => Number(typeof e.radius === "number" ? e.radius : (radius?.value ?? 0));
  const source = { reset: () => undefined };
  const draw = (): void => {
    const [x, y] = [latitude.value, longitude.value];
    const at = typeof x === "number" && typeof y === "number";
    if (at) marker.setLngLat([y, x]).addTo(map);
    else marker.remove();
    const ring = at && meters() > 0 ? circle(x, y, meters()) : null;
    (map.getSource(id) as { setData(d: unknown): void } | undefined)?.setData({
      type: "FeatureCollection",
      features: ring ? [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [ring] } }] : [],
    });
    if (selection && e.columns)
      selection.update({
        source,
        meta: { type: "circle" },
        fields: e.columns.map((c) => column(c)),
        value: ring ? [x, y, meters()] : null,
        predicate: ring ? verbatim(withinSql(e.columns, x as number, y as number, meters())) : null,
      });
  };
  const set = (x: number, y: number): void => {
    latitude.update(x);
    longitude.update(y);
  };
  // The latitude and longitude are set one after the other: draw once both are there, so the selection queries once.
  let queued = false;
  const redraw = (): void => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      draw();
    });
  };
  [latitude, longitude, radius].forEach((p) => p?.addEventListener("value", redraw));
  map.on("click", (ev) => {
    if (!isDrawingAt(map, ev.lngLat)) set(ev.lngLat.lat, ev.lngLat.lng);
  });
  marker.on("dragend", () => {
    const at = marker.getLngLat();
    set(at.lat, at.lng);
  });
  const fn = e.search ? ctx.functions?.[e.search] : undefined;
  if (e.search && !fn) throw new Error(`No function "${e.search}" for the map's search`);
  if (fn)
    searchBox(view, fn, coordinator, (x, y) => {
      set(x, y);
      map.flyTo({ center: [y, x], zoom: Math.max(map.getZoom(), 14) });
    });
  draw();
};

/** The latitude and longitude columns an interactor selects by: its own, or those of the first mark that has them */
const placeColumns = (view: MapView, e: { select: string; columns?: [string, string] }): [string, string] => {
  const first = view.layers.find((l) => l.mark.latitude && l.mark.longitude)?.mark;
  const columns = e.columns ?? (first ? [first.latitude as string, first.longitude as string] : null);
  if (!columns) throw new Error(`The "${e.select}" interactor needs "columns", or a mark with "latitude" and "longitude" before it`);
  return columns as [string, string];
};

/** Select the rows inside the region drawn. A crossfilter leaves the map's own marks whole, so the region can be drawn again. */
const draw = async (view: MapView, e: Extract<MapInteractor, { select: "draw" }>): Promise<void> => {
  const { ctx } = view;
  const unknown = e.tools?.find((t) => !DRAW_TOOLS.includes(t));
  if (unknown || e.tools?.length === 0) throw new Error(`The "tools" of "draw" are ${DRAW_TOOLS.map((t) => `"${t}"`).join(" and ")}`);
  const columns = placeColumns(view, e);
  const selection = resolve(ctx, e.as, () => Selection.intersect());
  if (!selection) throw new Error('The "draw" interactor needs "as", the Selection it sets');
  const map = await view.ready;
  const region = drawRegion(view.element, map, {
    tools: e.tools,
    tone: ctx.tone,
    locale: ctx.locale,
    onError: ctx.onError ?? console.error,
    onRegion: (ring) =>
      selection.update({
        source,
        clients: new Set(view.layers),
        meta: { type: "region" },
        fields: columns.map((c) => column(c)),
        value: ring,
        predicate: ring ? verbatim(insideSql(columns, ring)) : null,
      }),
  });
  const source = { describe: () => (ctx.locale?.startsWith("ja") ? "囲んだ範囲" : "Region drawn"), reset: () => region.clear() };
};

/** Select the rows in view. The map's own marks are not filtered by it: they show the view anyway. */
const extent = async (view: MapView, e: Extract<MapInteractor, { select: "extent" }>): Promise<void> => {
  const selection = resolve(view.ctx, e.as, () => Selection.intersect());
  const columns = placeColumns(view, e);
  if (!selection) throw new Error('The "extent" interactor needs "as", the Selection it sets');
  const map = await view.ready;
  const update = (): void => {
    const b = view.bounds();
    if (b)
      selection.update(
        clauseIntervals(
          columns.map((c) => column(c)),
          [
            [b[1], b[3]],
            [b[0], b[2]],
          ],
          { source: view, clients: new Set(view.layers) },
        ),
      );
  };
  map.on("moveend", update);
  update();
};

/** queriaMap(options): the element of a map whose marks are Mosaic clients of the coordinator. */
export const queriaMap = (coordinator: Coordinator, ctx: MapContext, options: MapOptions): HTMLElement => {
  const view = new MapView(options, ctx);
  // Keep the connection order for mixed layers and selections initialized by the camera.
  const independent = options.entries.every((e) =>
    "mark" in e ? e.visible === false || (e.mark === "dot" && !Array.isArray(e.data) && e.minZoom === undefined) : e.select !== "extent",
  );
  let last: LayerClient | null = null;
  options.entries.forEach((e) => {
    if ("mark" in e) {
      if (e.visible === false) return;
      const client = new LayerClient(view, view.layers.length, e);
      view.layers.push(client);
      last = client;
      if (Array.isArray(e.data)) {
        // Reported like a mark whose query cannot be made, so the other blocks of the document are still drawn.
        if (e.mark === "grid") {
          client.queryError(new Error('A "grid" mark counts the rows of a table: give it {"from": ...}'));
          return;
        }
        if (e.minZoom !== undefined || e.maxZoom !== undefined) {
          client.queryError(new Error('"minZoom" and "maxZoom" query the rows in view: give the mark {"from": ...}'));
          return;
        }
        void track(ctx, view.ready.then(() => client.queryResult(rowsTable(e.data as Record<string, unknown>[]))));
        return;
      }
      // Defer until toggle keys and all sibling clients are registered. Only draw needs the style.
      const start = independent ? Promise.resolve() : view.ready;
      const connected = start.then(() => {
        if (!ctx.finalized) return coordinator.connect(client);
      });
      void track(ctx, Promise.all([view.ready, connected]));
      return;
    }
    if (e.select === "click") {
      void click(view, e, coordinator).catch((err: unknown) => console.error(err));
      return;
    }
    if (e.select === "draw") {
      void draw(view, e).catch((err: unknown) => (ctx.onError ?? console.error)(err));
      return;
    }
    if (e.select === "extent") {
      void extent(view, e).catch((err: unknown) => console.error(err));
      return;
    }
    if (e.select === "toggle" && last) {
      const selection = resolve(ctx, e.as, () => Selection.intersect());
      const client = last;
      // Set before the client connects, once the map is there: its first query reads the columns.
      if (e.columns && client.mark.mark !== "area") client.keys = [...new Set([...client.keys, ...e.columns])];
      if (selection) void toggle(client, selection, e.columns).catch((err: unknown) => console.error(err));
    }
  });
  return view.element;
};

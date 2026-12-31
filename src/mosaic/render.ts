// Drawing a document with Mosaic. Loaded on first use, so pages that only run SQL do not load Mosaic and Plot.
import {
  Coordinator,
  type ArrowIPCBytes,
  type ArrowQueryRequest,
  type Connector,
  type ConnectorQueryOptions,
  type ExecQueryRequest,
  type Param,
  type Selection,
  isSelection,
} from "@uwdata/mosaic-core";
import { createTable } from "@uwdata/mosaic-sql";
import type { TableView } from "./table-view.js";
import type { Tone } from "../render/look.js";
import { type Theme, themeOf } from "../render/themes.js";
import type { queriaMap, MapContext, MapOptions, SearchFn } from "../mosaic-map/map.js";
import { queriaTable, type TableOptions } from "./table.js";
import { queriaKpi, queriaValue, type KpiOptions } from "./kpi.js";
import type { ValueOptions } from "./value.js";
import type { FocusPlot } from "./focus.js";
import { dropReplaced } from "./include.js";
import type { PlotLink } from "./link.js";
import { type Edge, followThrough, type Through } from "./relations.js";
import { keepLinks } from "./href.js";
import { followingMenu } from "./menu.js";
import { queriaSearch } from "./search.js";
import { queriaRange, type RangeOptions } from "./range.js";
import { keptSlider } from "./slider.js";
import { argParams, argValues, declaredValue, isCompute, paramValue, tableStatements, type ComputeData, type ComputeFn, type ComputeTable } from "./compute.js";
import { fromNames, readersOf, usedData, withLook } from "./theme.js";
import { setValues, splitValues } from "./selection-value.js";
import { showError } from "./show-error.js";
import { placePlotLegends } from "./legend.js";
import { groupedColors, groupsSql, mirroredAmounts } from "./groups.js";
import { orderAxes, orderedAxes, orderSql, ordersRows, type OrderPart } from "./order.js";
import { colorParts, type ColorPart, rangeSql, signedColors } from "./signs.js";
import { pairWholes, type Wholes } from "./whole.js";

type Spec = Record<string, unknown>;

// These flags are defined only in specialized builds.
declare const __QUERIA_OMIT_TABLE__: boolean;
declare const __QUERIA_OMIT_KPI__: boolean;
declare const __QUERIA_OMIT_VALUE__: boolean;
declare const __QUERIA_OMIT_MENU__: boolean;
declare const __QUERIA_OMIT_SEARCH__: boolean;
declare const __QUERIA_OMIT_RANGE__: boolean;
declare const __QUERIA_OMIT_SLIDER__: boolean;

/** Mosaic's inputs, and the map, the KPI and the number in a sentence Queria adds as ones. */
const INPUTS = new Set(["menu", "search", "slider", "range", "table", "queriaMap", "kpi", "value"]);

export type DrawOptions = {
  renderer: TableView | typeof import("./plot-api.js");
  renderMap?: typeof queriaMap;
  connector: Connector;
  /** The schema of the tables Mosaic creates, so that documents on one page keep their tables apart. */
  schema: string;
  tone: Tone;
  /** The colors of the charts and maps */
  theme?: Theme;
  font: string;
  locale?: string;
  cooperativeGestures?: boolean;
  /** The API key for maps.queria.io */
  mapKey?: string;
  /** Prefer the compact background for point-only maps without an explicit basemap or overlays. */
  preferLiteBasemap?: boolean;
  /** The functions data of type "compute" and the maps' search boxes name */
  functions?: Readonly<Record<string, ComputeFn | SearchFn>>;
  /** Puts the whole behind the marks of a spec that a click filters */
  behind?: Wholes["behind"];
  /** The relations of the document's data, and the Selections that filter other data by them */
  edges?: readonly Edge[];
  through?: readonly Through[];
  /** Called before computed data first change, when the recorded answers stop matching */
  onCompute?: () => void;
  /** Called when a plot cannot draw its rows, or the data cannot be made */
  onError?: (error: unknown) => void;
  /**
   * Whether a query of Queria's own (the order of an axis, the range of a color) is sent. Recorded answers made before
   * those queries have none for them, and a miss would start DuckDB only to answer it.
   */
  canQuery?: (sql: string) => boolean;
  /** Base tables come from recorded IPC on a cache miss. Never queue their original SQL. */
  restored?: boolean;
  /**
   * Whether queries sent at the same moment are merged into one, as by default. Which ones are merged changes with the
   * timing of each draw, so the SQL that is recorded or answered from a record must not be.
   */
  consolidate?: boolean;
};

/** Whether a spec, at any depth of hconcat and vconcat, needs a query of Queria's own before it is drawn */
const readsOwn = (spec: Spec, isOrdered: (from: string) => boolean): boolean =>
  (["hconcat", "vconcat"] as const).some((k) => Array.isArray(spec[k]) && (spec[k] as unknown[]).some((s) => typeof s === "object" && s !== null && readsOwn(s as Spec, isOrdered))) ||
  Object.keys(orderedAxes(spec, isOrdered)).length > 0 ||
  colorParts(spec).length > 0;

/** The rows of a query's answer */
const rowsOf = (table: unknown): Record<string, unknown>[] => (table as { toArray(): Record<string, unknown>[] }).toArray();

const frame = (): Promise<void> =>
  new Promise((done) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => done()) : setTimeout(done, 16)));

type Target = { el: HTMLElement; spec: Spec; title?: string; link?: PlotLink };

/** A document's Mosaic app: one coordinator and one set of Params, drawn into its elements a group of specs at a time. */
export type DocApp = {
  coordinator: Coordinator;
  /** The document's Params and Selections by name */
  params: Map<string, Param<unknown> | Selection>;
  /** Draw the specs into their elements. The data they read become tables the first time a spec reads them. */
  draw: (targets: readonly Target[]) => Promise<void>;
  /** Include tables that have not been needed yet, e.g. on unopened tabs. */
  prepareRecording: (names: string[]) => Promise<boolean>;
  /** Resolves once every query has been answered and the plots have drawn their results */
  settled: () => Promise<void>;
  finalize: () => void;
};

/**
 * Start a document as one Mosaic app: specs drawn later, such as the blocks of a tab opened later, share its tables and
 * Params, so a selection in one spec filters the others.
 */
export const startDoc = (data: Readonly<Record<string, Spec>>, params: Readonly<Record<string, unknown>>, options: DrawOptions): DocApp => {
  // The views are drawn at once, and their queries wait until the data are made: the data can take long (attaching
  // the datasets, an isochrone by car), and the maps and the inputs need none of it to show.
  const { renderer } = options;
  if ("steadyLines" in renderer) renderer.steadyLines();
  const setup = new Coordinator(options.connector, { logger: null });
  let ready: Promise<void> = Promise.resolve();
  function query(req: ArrowQueryRequest, o?: ConnectorQueryOptions): Promise<ArrowIPCBytes>;
  function query(req: ExecQueryRequest, o?: ConnectorQueryOptions): Promise<void>;
  async function query(req: ArrowQueryRequest | ExecQueryRequest, o?: ConnectorQueryOptions): Promise<ArrowIPCBytes | void> {
    await ready;
    return req.type === "exec" ? options.connector.query(req, o) : options.connector.query(req, o);
  }
  const gated: Connector = { query };
  const coordinator = new Coordinator(gated, { logger: null, consolidate: options.consolidate, preagg: { schema: options.schema } });
  const active = new Map<string, Param<unknown> | Selection>();
  const ctx: MapContext = { params: active, tone: options.tone, colors: options.theme?.map, locale: options.locale, cooperativeGestures: options.cooperativeGestures, mapKey: options.mapKey, preferLiteBasemap: options.preferLiteBasemap, onError: options.onError, maps: [], pending: new Set(), functions: options.functions };
  const { renderMap } = options;
  const api = "createAPIContext" in renderer && renderer.createAPIContext({
    coordinator,
    extensions: {
      ...(renderMap && { queriaMap: (o: MapOptions) => renderMap(coordinator, ctx, o) }),
      ...(typeof __QUERIA_OMIT_TABLE__ === "undefined" && { table: (o: TableOptions) => queriaTable(coordinator, o, options.locale) }),
      ...(typeof __QUERIA_OMIT_KPI__ === "undefined" && { kpi: (o: KpiOptions) => queriaKpi(coordinator, o, options.locale, active) }),
      ...(typeof __QUERIA_OMIT_VALUE__ === "undefined" && { value: (o: ValueOptions) => queriaValue(coordinator, o, options.locale, active) }),
      ...(typeof __QUERIA_OMIT_MENU__ === "undefined" && { menu: (o: Parameters<typeof followingMenu>[1]) => followingMenu(coordinator, o, options.locale) }),
      ...(typeof __QUERIA_OMIT_SEARCH__ === "undefined" && { search: (o: Parameters<typeof queriaSearch>[1]) => queriaSearch(coordinator, o, options.locale) }),
      ...(typeof __QUERIA_OMIT_RANGE__ === "undefined" && { range: (o: RangeOptions) => queriaRange(coordinator, o) }),
      ...(typeof __QUERIA_OMIT_SLIDER__ === "undefined" && { slider: (o: Parameters<typeof keptSlider>[1]) => keptSlider(coordinator, o) }),
    },
  });
  const theme = options.theme ?? themeOf(undefined, options.tone);
  const look = { tone: options.tone, theme, font: options.font, locale: options.locale };
  const { params: declared, values } = splitValues(params);
  // The data made into tables so far, and the elements drawn into
  const made = new Set<string>();
  const drawnInto: HTMLElement[] = [];
  // Before the first draw the Params are not made yet: their values are the declared ones.
  const valueOf = (p: string): unknown => (active.has(p) ? paramValue(active.get(p)) : declaredValue(params, p));
  const functionOf = (name: string, d: ComputeData): ComputeFn => {
    const found = options.functions?.[d.fn];
    if (found && "columns" in found) return found;
    throw new Error(`No function "${d.fn}" with "columns" for the data "${name}"`);
  };
  const compute = async (name: string, d: ComputeData, c: Coordinator = coordinator): Promise<void> => {
    const fn = functionOf(name, d);
    const args = argValues(d.args, valueOf);
    // Until every arg has a value, the table is there with no rows.
    const rows = Object.values(args).some((v) => v === null || v === undefined)
      ? []
      : await fn.run(args, { query: (sql) => c.query(sql) as Promise<ComputeTable> });
    for (const sql of tableStatements(name, fn.columns, rows)) await c.exec(sql);
  };
  // The data computed from Params and the data that read them: their rows change after a draw.
  const changing = new Set(Object.entries(data).flatMap(([name, d]) => (isCompute(d) ? [name, ...readersOf(data, name)] : [])));
  // A change of an arg computes the table again, makes the data that read it again, and queries every view again.
  // Params set together, such as the longitude and latitude of a click, compute once.
  let changed = false;
  let running = Promise.resolve();
  const queued = new Set<string>();
  const follow = (name: string, d: ComputeData): void =>
    argParams(d.args).forEach((p) =>
      active.get(p)?.addEventListener("value", () => {
        if (queued.has(name)) return;
        queued.add(name);
        if (!changed) options.onCompute?.();
        changed = true;
        running = running
          .then(async () => {
            queued.delete(name);
            await compute(name, d);
            for (const r of readersOf(data, name).filter((n) => made.has(n) && !isCompute(data[n])))
              await coordinator.exec(`CREATE OR REPLACE TABLE "${r}" AS ${String(data[r].query)}`);
            coordinator.clear({ clients: false, cache: true });
            [...coordinator.clients].forEach((c) => void c.requestQuery());
          })
          .catch((e: unknown) => console.error(e));
      }),
    );
  // Until the views have their answers: the queries a view starts with go to DuckDB before the data of the next draw.
  const answered = async (): Promise<void> => {
    for (let round = 0; round < 10; round++) {
      const pending = [...coordinator.clients].map((c) => c.pending);
      await Promise.allSettled(pending);
      await new Promise((done) => setTimeout(done, 0));
      if ([...coordinator.clients].every((c, i) => c.pending === pending[i])) return;
    }
  };
  const makeTables = async (entries: [string, Spec][]) => {
    if ("query" in renderer) {
      if (entries.length) await setup.exec([createTable(renderer.options.from, renderer.query, { replace: true, view: true })]);
      return;
    }
    const { astToDOM, parseSpec, createAPIContext } = renderer;
    const tables = Object.fromEntries(entries.filter(([, d]) => !isCompute(d)).map(([name, d]) => [name, { replace: true, ...d }]));
    // The document schema validates Queria inputs that Mosaic's types do not know.
    await astToDOM(parseSpec({ data: tables, vconcat: [] } as never), { api: createAPIContext({ coordinator: setup }) } as never);
  };
  const prepareRecording = async (names: string[]) => {
    // Recomputing a parameterized dependency would make the saved rows stale.
    if (names.some((name) => changing.has(name))) return false;
    const pending = Object.entries(usedData(data, names.map(from => ({ from })))).filter(([name]) => !made.has(name));
    if (pending.length) {
      await makeTables(pending);
      pending.forEach(([name]) => made.add(name));
    }
    return true;
  };
  let first = true;
  const drawOnce = async (targets: readonly Target[]): Promise<void> => {
    const specs = targets.map((t) => withLook(t.spec, { ...look, title: t.title }));
    const from = fromNames(specs);
    // A selection made on another data reads the data between them, which may have no view.
    const passed = (options.through ?? []).filter((t) => from.has(t.to)).flatMap((t) => t.reads.map((name) => ({ from: name })));
    const fresh = Object.entries(usedData(data, [...specs, ...passed])).filter(([name]) => !made.has(name));
    const computed = fresh.filter((e): e is [string, ComputeData] => isCompute(e[1]));
    computed.forEach(([name, d]) => functionOf(name, d));
    // The computed tables are there before Mosaic makes the data that read them. The views' queries wait for both.
    const making = ready
      .catch(() => undefined)
      .then(async () => {
        for (const [name, d] of computed) await compute(name, d, setup);
        if (!options.restored) await makeTables(fresh);
      });
    ready = making;
    // A view whose query fails shows the error; `settled` waits for the data.
    running = running.then(() => making).catch((e: unknown) => console.error(e));
    // Axes whose marks keep the order of their rows get their values as the domain, read once the data are made.
    // When the data cannot be read, the plot shows the error of its own query. The domain is read once, so data
    // computed again from Params are left to Plot: their rows change after the draw.
    const readOwn = async (from: string, sql: string): Promise<Record<string, unknown>[]> => {
      if (changing.has(from)) throw new Error(`The rows of "${from}" change with its Params`);
      if (options.canQuery && !options.canQuery(sql)) throw new Error(`No answer without DuckDB for: ${sql}`);
      return rowsOf(await coordinator.query(sql));
    };
    const readOrder = async (part: OrderPart) => (await readOwn(part.from, orderSql(part))).map((r) => r.v);
    // Numbers that cross 0 are colored red to blue around it. Read before the look, which picks the colors.
    const readRange = async (part: ColorPart) => (await readOwn(part.from, rangeSql(part)))[0] ?? { lo: null, hi: null };
    const readNames = async (part: ColorPart) => (await readOwn(part.from, groupsSql(part))).map((r) => r.v);
    const isOrdered = (from: string): boolean => typeof data[from]?.query === "string" && ordersRows(String(data[from].query));
    const own = async (spec: Spec, title?: string): Promise<Spec> => {
      const signed = await signedColors(spec, readRange).catch(() => spec);
      const colored = await groupedColors(signed, theme, readNames);
      const looked = withLook(await mirroredAmounts(colored, options.locale, readOwn), { ...look, title });
      return orderAxes(looked, readOrder, isOrdered).catch(() => looked);
    };
    // Params already made are kept: Mosaic makes only the ones it has not.
    const place = async (group: readonly Target[]): Promise<void> => {
      if (group.length === 0) return;
      if ("query" in renderer) {
        if (typeof __QUERIA_OMIT_TABLE__ === "undefined") {
          const { el } = group[0];
          el.replaceChildren(queriaTable(coordinator, renderer.options, options.locale));
          drawnInto.push(el);
        }
        return;
      }
      const { parseSpec, astToDOM, fitPlots, linkPlot } = renderer;
      const ast = parseSpec({ params: declared, vconcat: group.map((t) => options.behind?.(t.spec) ?? t.spec) } as never, { inputs: INPUTS } as never);
      const { element } = await astToDOM(ast, { api, params: active } as never);
      pairWholes(active);
      fitPlots(element, { tone: options.tone, onError: options.onError });
      placePlotLegends(element);
      [...element.children].forEach(keepLinks);
      if (first) dropReplaced(active, declared);
      if (first) setValues(active, values);
      if (first) followThrough(active, options.edges ?? [], options.through ?? []);
      first = false;
      const children = [...element.children] as HTMLElement[];
      group.forEach(({ link }, i) => {
        const selection = link && active.get(link.as);
        const plot = (children[i]?.matches("div.plot") ? children[i] : children[i]?.querySelector("div.plot")) as (Element & { value?: FocusPlot }) | null;
        if (link && isSelection(selection) && plot?.value) linkPlot(plot.value, { ...link, selection });
      });
      group.forEach((t, i) => children[i] && (t.el.replaceChildren(children[i]), drawnInto.push(t.el)));
    };
    // The views that need no query of Queria's own are drawn at once. The others wait for their data to be made.
    const looked = targets.map((t, i) => ({ el: t.el, spec: specs[i], raw: t.spec, title: t.title, link: t.link, waits: readsOwn(t.spec, isOrdered) }));
    await place(looked.filter((t) => !t.waits));
    const waiting = looked.filter((t) => t.waits);
    await place(await Promise.all(waiting.map(async (t) => ({ el: t.el, link: t.link, spec: await own(t.raw, t.title) }))));
    // When the data cannot be made, the views that read them have no rows: they say why instead of showing empty.
    const failed = await making.then(
      () => undefined,
      (e: unknown) => e ?? new Error("The data could not be made"),
    );
    if (failed === undefined) {
      fresh.forEach(([name]) => made.add(name));
      computed.forEach(([name, d]) => follow(name, d));
    } else {
      const names = new Set(fresh.map(([name]) => name));
      looked.filter((t) => Object.keys(usedData(data, [t.spec])).some((n) => names.has(n))).forEach((t) => showError(t.el, failed));
      options.onError?.(failed);
    }
    await answered();
  };
  // One draw at a time: a later draw reads the tables and Params an earlier one makes.
  let drawing = Promise.resolve();
  let finalized = false;
  const draw = (targets: readonly Target[]): Promise<void> => {
    const next = drawing.then(() => (targets.length > 0 && !finalized ? drawOnce(targets) : undefined));
    drawing = next.catch(() => undefined);
    return next;
  };
  const settled = async (): Promise<void> => {
    await drawing;
    // Results can start more queries (a plot asks for its domain first), so wait until a round starts none.
    for (let round = 0; round < 10; round++) {
      const pending = [...coordinator.clients].map((c) => c.pending);
      const work = [...(ctx.pending ?? [])];
      await Promise.all([...pending, ...work, running]);
      await frame();
      await frame();
      if ([...coordinator.clients].every((c, i) => c.pending === pending[i]) && (ctx.pending?.size ?? 0) === 0) return;
    }
  };
  return {
    coordinator,
    params: active,
    prepareRecording,
    draw,
    settled,
    finalize: () => {
      finalized = true;
      coordinator.clear();
      ctx.finalized = true;
      ctx.maps?.forEach((m) => m.remove());
      drawnInto.forEach((el) => el.replaceChildren());
    },
  };
};

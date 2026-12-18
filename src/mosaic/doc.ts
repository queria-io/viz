// Documents of version 3: Mosaic's data and params shared by blocks laid out in reading order or on a grid.
import type { Connector, Param, Selection } from "@uwdata/mosaic-core";
import type { Connection } from "../client.js";
import { fontOf, toneOf, type Tone } from "../render/look.js";
import { bytesOf, queriaConnector, recordingConnector, replayConnector, sameVersions, versionsOf, type Recorded } from "./connector.js";
import type { ComputeData, ComputeFn } from "./compute.js";
import type { SearchFn } from "../mosaic-map/map.js";
import type { DocApp } from "./render.js";
import { fromNames, hashOf, usedData } from "./theme.js";
import { splitTextValues, textValues, type ValueSpec } from "./value.js";

type Spec = Record<string, unknown>;

/** Where a block sits on the 12 columns of the grid layout, in columns and rows of 64px. */
export type Place = { x: number; y: number; w: number; h: number };

type BlockBase = { id: string; title?: string; tab?: string; place?: Place };

/** A block of a document: a Mosaic spec (a plot, an input, a map, a table or their concat), text, or an image. */
export type DocBlock = BlockBase &
  ({ type: "spec"; spec: Spec } | { type: "text"; markdown: string } | { type: "image"; src: string; alt: string; width?: number; height?: number });

/** A document. `data` and `params` are Mosaic's, shared by every block. */
export type Doc = {
  version?: 3;
  title?: string;
  description?: string;
  /** flow: blocks in reading order; grid: on 12 columns by `place` */
  layout?: "flow" | "grid";
  tabs?: { id: string; title: string }[];
  /** Mosaic's data, and data computed by a function of `functions` */
  data?: Record<string, ({ type: "table"; query: string } & Spec) | ComputeData>;
  params?: Record<string, unknown>;
  blocks: DocBlock[];
};

export type RenderDocOptions = {
  /** Runs the SQL. Needed unless every query has a recorded answer, or the marks are given their rows. */
  connection?: Pick<Connection, "arrow" | "sources">;
  /**
   * Recorded answers: queries are answered from them, and the others go to the connection. With a connection, they
   * are used only when every dataset is still at the version they were recorded from.
   */
  recorded?: Recorded;
  /** A Mosaic Connector of your own, used instead of the connection. */
  connector?: Connector;
  /** Keep every query and its answer, read back with `recorded()`. */
  record?: boolean;
  /** Light or dark colors. By default, dark when the element's text is light. */
  theme?: Tone;
  /** The language of numbers. By default the page's `lang`. */
  locale?: string;
  /**
   * Draw a text block. `values` are the elements of its `:value[text]{...}` directives, in the order they are
   * written (code left out, see `splitTextValues`), to put where they are. By default the Markdown is shown as plain
   * text with the values in it.
   */
  text?: (markdown: string, el: HTMLElement, values: readonly HTMLElement[]) => void;
  /** Resolve title and description directives with the views. Called with plain text after the first draw and on changes. */
  onMetadata?: (metadata: { title: string; description: string }) => void;
  /** Zoom maps with Ctrl and the wheel only, so the page scrolls past them. */
  cooperativeGestures?: boolean;
  /** The API key that maps.queria.io counts the maps' loads against. Without one, the trial limit per IP address applies. */
  mapKey?: string;
  /** The functions data of type "compute" and the maps' search boxes call, by name */
  functions?: Readonly<Record<string, ComputeFn | SearchFn>>;
  /** Called when a plot cannot draw its rows, or the data cannot be made. The blocks show the error in their place. */
  onError?: (error: unknown) => void;
};

export type RenderedDoc = {
  /** The document's Params and Selections by name */
  params: Map<string, Param<unknown> | Selection>;
  /** Resolves once every query has been answered and the plots have drawn their results */
  settled: () => Promise<void>;
  /** The queries of the first view and their answers, with the versions of the datasets, when `record` is set */
  recorded: () => Promise<Recorded>;
  /** Run SQL on the document's tables, such as the row count of a data, and return the rows */
  query: (sql: string) => Promise<Record<string, unknown>[]>;
  finalize: () => void;
};

/** Rows of the grid layout, in pixels */
export const ROW_HEIGHT = 64;
const GAP = 12;

const div = (style = "", className = ""): HTMLDivElement => Object.assign(document.createElement("div"), { style, className });

const SAFE_SRC = /^(https?:|data:image\/)/i;

/** The elements of a text block's numbers, with their specs. A directive that cannot be read shows its problem. */
const valueSlots = (markdown: string): { el: HTMLSpanElement; spec?: ValueSpec }[] =>
  textValues(markdown).map((v) => {
    const el = document.createElement("span");
    if (v.spec) el.textContent = v.spec.placeholder ?? "";
    else Object.assign(el, { textContent: "–", title: v.problem });
    return { el, spec: v.spec };
  });

// Keep these value inputs outside the layout. Only read their values, never an error drawn in the slot.
const metadataSlots = (doc: Doc, notify: NonNullable<RenderDocOptions["onMetadata"]>) => {
  const field = (source = "") => {
    const values = valueSlots(source);
    const read = () => splitTextValues(source, (i) => {
      const { el, spec } = values[i];
      const value = el.querySelector(".queria-value");
      return value && !value.hasAttribute("data-missing") ? value.textContent : spec?.placeholder ?? "–";
    }).join("");
    return { values, read };
  };
  const title = field(doc.title);
  const description = field(doc.description);
  const values = [...title.values, ...description.values];
  let previous: { title: string; description: string } | undefined;
  const update = () => {
    const next = { title: title.read(), description: description.read() };
    if (previous?.title === next.title && previous.description === next.description) return;
    previous = next;
    notify(next);
  };
  const observer = new MutationObserver(update);
  let stopped = false;
  return {
    values,
    start() {
      if (stopped) return;
      for (const { el } of values) observer.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-missing"] });
      update();
    },
    stop() {
      stopped = true;
      observer.disconnect();
    },
  };
};

/** The block's frame, the element its content goes in, and the numbers in its text. */
const frame = (block: DocBlock, text: RenderDocOptions["text"]) => {
  const box = div("min-width:0", "queria-block");
  box.dataset.block = block.id;
  if (block.title) {
    const h = Object.assign(document.createElement("h3"), { textContent: block.title, className: "queria-block-title" });
    h.style.cssText = "margin:0 0 8px;font-size:15px;font-weight:600";
    box.append(h);
  }
  const body = div("min-width:0");
  box.append(body);
  const values = block.type === "text" ? valueSlots(block.markdown) : [];
  if (block.type === "text") {
    const els = values.map((v) => v.el);
    if (text) text(block.markdown, body, els);
    else Object.assign(body.style, { whiteSpace: "pre-line" }), body.append(...splitTextValues(block.markdown, (i) => els[i]));
  } else if (block.type === "image" && SAFE_SRC.test(block.src)) {
    const img = Object.assign(document.createElement("img"), { src: block.src, alt: block.alt, style: "max-width:100%;height:auto" });
    if (block.width) img.width = block.width;
    if (block.height) img.height = block.height;
    body.append(img);
  }
  return { box, body, values };
};

/** A spec sized to its slot: a plot or a map without a size takes the slot's width and, on the grid, its height. */
const sized = (spec: Spec, width: number, height: number | null): Spec => {
  if (Array.isArray(spec.plot) || Array.isArray(spec.map) || spec.input === "table")
    return {
      ...(width > 0 && Array.isArray(spec.plot) && { width }),
      ...(height !== null && { height }),
      ...spec,
    };
  return spec;
};

/** The tab a block is shown in: undefined when the document has no tabs */
const tabOf = (doc: Doc, block: DocBlock): string | undefined => (doc.tabs?.length ? (block.tab ?? doc.tabs[0].id) : undefined);

/**
 * Lay out the blocks: in reading order (flow) or on 12 columns (grid). Tabs show the blocks of one tab at a time, and
 * `onShow` is called when a tab is shown.
 */
const layout = (el: HTMLElement, doc: Doc, text: RenderDocOptions["text"], onShow: (tab: string) => void) => {
  const grid = doc.layout === "grid";
  const root = div("display:flex;flex-direction:column;gap:16px", `queria-doc queria-doc-${grid ? "grid" : "flow"}`);
  el.replaceChildren(root);
  const frames = doc.blocks.map((b) => ({ block: b, ...frame(b, text) }));
  const tabs = doc.tabs ?? [];
  const panes = new Map<string | undefined, HTMLDivElement>();
  const pane = (tab: string | undefined): HTMLDivElement => {
    let p = panes.get(tab);
    if (!p) {
      p = grid
        ? div(`display:grid;grid-template-columns:repeat(12,minmax(0,1fr));grid-auto-rows:${ROW_HEIGHT}px;gap:${GAP}px`)
        : div("display:flex;flex-direction:column;gap:24px");
      panes.set(tab, p);
      root.append(p);
    }
    return p;
  };
  if (tabs.length > 0) {
    const bar = div("display:flex;gap:4px;border-bottom:1px solid currentColor", "queria-tabs");
    root.prepend(bar);
    const show = (id: string) => {
      panes.forEach((p, tab) => (p.style.display = tab === undefined || tab === id ? (grid ? "grid" : "flex") : "none"));
      [...bar.children].forEach((b) => b.setAttribute("aria-selected", String((b as HTMLElement).dataset.tab === id)));
    };
    tabs.forEach((t) => {
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: t.title, style: "padding:6px 10px;background:none;border:0;cursor:pointer;color:inherit" });
      b.dataset.tab = t.id;
      b.setAttribute("role", "tab");
      b.onclick = () => (show(t.id), onShow(t.id));
      bar.append(b);
    });
    tabs.forEach((t) => pane(t.id));
    queueMicrotask(() => show(tabs[0].id));
  }
  frames.forEach(({ block, box }) => {
    const p = pane(tabOf(doc, block));
    if (grid && block.place) {
      const { x, y, w, h } = block.place;
      box.style.gridColumn = `${x + 1} / span ${w}`;
      box.style.gridRow = `${y + 1} / span ${h}`;
    }
    p.append(box);
  });
  return frames;
};

/** The connector of a document drawn without a connection: SQL it still sends, such as a search box's, fails with a clear message. */
const noConnector = {
  query: async ({ type, sql }: { type: string; sql: string }) => {
    if (type === "exec") return undefined;
    throw new Error(`renderDoc needs a connection, a connector or recorded answers to run: ${sql}`);
  },
} as Connector;

/**
 * Draw a document into an element. Its data become tables in DuckDB once, and its blocks are drawn by one Mosaic
 * coordinator, so a selection in one block filters the others. With `recorded`, recorded queries are answered without
 * DuckDB; the others go to the connection.
 */
export const renderDoc = async (el: HTMLElement, doc: Doc, options: RenderDocOptions = {}): Promise<RenderedDoc> => {
  const style = getComputedStyle(el);
  const tone = options.theme ?? toneOf(style.color);
  const font = fontOf(style.fontFamily) ?? "system-ui, sans-serif";
  const locale = options.locale ?? (el.closest("[lang]")?.getAttribute("lang") || undefined);
  const frames = layout(el, doc, options.text, (tab) => showTab(tab));
  const root = el.firstElementChild;
  const specs = frames.filter((f): f is typeof f & { block: { type: "spec"; spec: Spec } } => f.block.type === "spec");
  // The numbers in the text are value inputs of the same coordinator, so they change with the views.
  const valueTargets = (f: { values: ReturnType<typeof valueSlots> }) => f.values.flatMap(({ el, spec }) => (spec ? [{ el: el as HTMLElement, spec: spec as Spec }] : []));
  const metadata = options.onMetadata && metadataSlots(doc, options.onMetadata);
  const header = metadata ? valueTargets(metadata) : [];
  const read = [...specs.map((f) => f.block.spec), ...frames.flatMap(valueTargets).map((t) => t.spec), ...header.map((t) => t.spec)];
  const target = ({ block, body }: (typeof specs)[number]) => {
    const height = doc.layout === "grid" && block.place ? block.place.h * ROW_HEIGHT + (block.place.h - 1) * GAP - (block.title ? 32 : 0) : null;
    return { el: body, title: block.title, spec: sized(block.spec, body.clientWidth, height) };
  };
  // A tab's blocks are drawn the first time it is shown: the data only its blocks read are not queried until then.
  // They are drawn one at a time, so a block shows as soon as the data it reads are made, while slower data are made.
  const shown = new Set<string | undefined>();
  // Tabs opened before the app has started are drawn once it has.
  let start: (app: DocApp) => void = () => undefined;
  const app = new Promise<DocApp>((resolve) => (start = resolve));
  let drawing = app.then(async (a) => {
    for (const t of header) await a.draw([t]).catch((error: unknown) => options.onError?.(error));
    metadata?.start();
  });
  const showTab = (tab: string | undefined): void => {
    if (shown.has(tab)) return;
    shown.add(tab);
    // Measured when shown: the blocks of a hidden tab have no width.
    const targets = [
      ...specs.filter((f) => tabOf(doc, f.block) === tab).map(target),
      ...frames.filter((f) => tabOf(doc, f.block) === tab).flatMap(valueTargets),
    ];
    drawing = drawing.then(async () => {
      const a = await app;
      // A block that cannot be drawn says why in its place, and the others are still drawn.
      for (const t of targets) await a.draw([t]).catch((e: unknown) => (t.el.textContent = e instanceof Error ? e.message : String(e)));
    });
  };
  const data = doc.data ?? {};
  // The params are part of the name: two documents with the same data but other values compute tables of their own.
  const schema = `q_${hashOf(JSON.stringify([usedData(data, read), doc.params ?? {}]))}`;
  const live = options.connector ?? (options.connection ? queriaConnector(options.connection, { schema }) : undefined);
  const versions = async () => versionsOf((await options.connection?.sources()) ?? []);
  const fresh = options.recorded && options.connection ? sameVersions(options.recorded.versions, await versions()) : true;
  const replay = options.recorded && fresh ? replayConnector(options.recorded.answers, { fallback: live }) : undefined;
  // A document whose marks are given their rows sends no SQL, and needs no connection.
  const reads = read.some((spec) => fromNames(spec).size > 0);
  if (!replay && !live && reads) throw new Error("renderDoc needs a connection, a connector or recorded answers");
  const base = replay ?? live ?? noConnector;
  const recorder = options.record ? recordingConnector(base) : undefined;
  const connector = recorder ?? base;
  const { startDoc } = await import("./render.js");
  const drawn = startDoc(data, doc.params ?? {}, {
    connector,
    schema,
    tone,
    font,
    locale,
    cooperativeGestures: options.cooperativeGestures,
    mapKey: options.mapKey,
    functions: options.functions,
    onError: options.onError,
    canQuery: replay ? (sql) => replay.has(sql) : undefined,
    // Recorded answers are of the first view: once computed data change, the queries go to DuckDB.
    onCompute: () => {
      replay?.live();
      recorder?.stop();
    },
  });
  start(drawn);
  showTab(doc.tabs?.length ? doc.tabs[0].id : undefined);
  return {
    params: drawn.params,
    settled: async () => {
      await drawing;
      await drawn.settled();
    },
    recorded: async () => ({ versions: await versions(), answers: { ...recorder?.answers } }),
    // Sent past the recorder: a query of the page's own, such as a row count, is not part of the document's record.
    query: async (sql) => {
      const { tableFromIPC } = await import("@uwdata/flechette");
      const res = await (base.query as (r: { type: string; sql: string }) => Promise<unknown>)({ type: "arrow", sql });
      return tableFromIPC(bytesOf(res), { useDate: true }).toArray() as Record<string, unknown>[];
    },
    finalize: () => {
      metadata?.stop();
      drawn.finalize();
      // Another document may have been drawn into the element since: leave it there.
      if (root !== null && root.parentNode === el) el.replaceChildren();
    },
  };
};

/**
 * Draw one Mosaic spec with its own data and params, such as a result shown by an AI chat. Same as renderDoc with
 * one block.
 */
export const renderSpec = (el: HTMLElement, spec: Spec, options: RenderDocOptions = {}): Promise<RenderedDoc> => {
  const { data, params, meta: _meta, ...view } = spec;
  return renderDoc(el, { data: (data ?? {}) as Doc["data"], params: (params ?? {}) as Doc["params"], blocks: [{ id: "spec", type: "spec", spec: view }] }, options);
};

// Documents of version 3: Mosaic's data and params shared by blocks laid out in reading order or on a grid.
import { loadArrays, privateSchema, splitArrays } from "./arrays.js";
import { controls, type DocControls } from "./controls.js";
import { checkFeatures } from "./features.js";
import type { Connector, Param, Selection } from "@uwdata/mosaic-core";
import type { ArrowConnection, SourceConnection } from "../connection.js";
import { fontOf, ROLES, TONES, toneOf, type Tone } from "../render/look.js";
import { isTheme, type Theme, themeOf, type ThemeSetting } from "../render/themes.js";
import { bytesOf, hasMerged, arrowConnector, recordingConnector, replayConnector, sameVersions, versionsOf, recordTables, tableFallback, type TableConnection, type Recorded } from "./connector.js";
import type { ComputeData, ComputeFn } from "./compute.js";
import type { SearchFn } from "../mosaic-map/map.js";
import { linkDoc } from "./link.js";
import { declaredThrough, edgesOf, type Relation, throughParams, withThrough } from "./relations.js";
import { wholesOf } from "./whole.js";
import { showError } from "./show-error.js";
import { tableView } from "./table-view.js";
import type { DocApp } from "./render.js";
import { followedIn, selectedLine, type SelectionLabels } from "./selected.js";
import { fromNames, hashOf, usedData } from "./theme.js";
import { splitTextValues, textValues, type ValueSpec } from "./value.js";

type Spec = Record<string, unknown>;

/** Where a block sits on the 12 columns of the grid layout, in columns and rows of 64px. */
export type Place = { x: number; y: number; w: number; h: number };

type BlockBase = {
  id: string;
  title?: string;
  /** What to read from the block, in a line under its title. Takes `:value[text]{...}` directives as text does. */
  description?: string;
  tab?: string;
  place?: Place;
  /** `false` keeps the block out of the clicks that filter the blocks reading the same data */
  link?: boolean;
};

/** A block of a document: a Mosaic spec (a plot, an input, a map, a table or their concat), text, or an image. */
export type DocBlock = BlockBase &
  ({ type: "spec"; spec: Spec } | { type: "text"; markdown: string } | { type: "image"; src: string; alt: string; width?: number; height?: number });

/** A document. `data` and `params` are Mosaic's, shared by every block. */
export type Doc = {
  version?: 3;
  title?: string;
  description?: string;
  /** The colors of its charts and maps: a theme by name, or `{ color: "#0b6e4f" }` to make one from a color */
  theme?: ThemeSetting;
  /** flow: blocks in reading order; grid: on 12 columns by `place`, or in one column where there is no room for 12 */
  layout?: "flow" | "grid";
  tabs?: { id: string; title: string }[];
  /** Mosaic's data, and data computed by a function of `functions` */
  data?: Record<string, ({ type: "table"; query: string } & Spec) | ComputeData>;
  params?: Record<string, unknown>;
  /** Which data the rows of a data belong to, so that a selection made on one filters the other */
  relations?: readonly Relation[];
  blocks: DocBlock[];
};

export type RenderDocOptions = {
  /** Display names for point selection buttons, by parameter, field and value. */
  selectionLabels?: SelectionLabels;
  /** Loaded once per document containing maps. The main entry supplies this by default. */
  loadMap?: () => Promise<Pick<typeof import("../mosaic-map/map.js"), "queriaMap">>;
  /** Run SQL as Arrow IPC. Supply sources for version checks on recorded answers. */
  connection?: ArrowConnection & Partial<SourceConnection & TableConnection>;
  /** Open only on a miss in a record with tables. The caller validates the document and its versions. */
  tableConnection?: () => TableConnection | Promise<TableConnection>;
  /**
   * Check the document and its versions before supplying a record with tables. For legacy
   * answers-only records the connection still checks the current versions and handles misses.
   */
  recorded?: Recorded;
  /** A Mosaic Connector of your own, used instead of the connection. */
  connector?: Connector;
  /** Keep every query and its answer, read back with `recorded()`. */
  record?: boolean;
  /** Light or dark colors. By default, dark when the element's text is light. */
  theme?: Tone;
  /** The theme of documents that name none, such as the one of the organization the page belongs to. */
  defaultTheme?: ThemeSetting;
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
  /** Height in pixels to leave free under a block of the grid layout, such as for a line the page adds. */
  reserve?: (block: DocBlock) => number;
  /** Zoom maps with Ctrl and the wheel only, so the page scrolls past them. */
  cooperativeGestures?: boolean;
  /** The API key that maps.queria.io counts the maps' loads against. Without one, only the base maps load, and their `layers` are left out. */
  mapKey?: string;
  /** Prefer the compact background for point-only maps without an explicit basemap or overlays. */
  preferLiteBasemap?: boolean;
  /** The functions data of type "compute" and the maps' search boxes call, by name */
  functions?: Readonly<Record<string, ComputeFn | SearchFn>>;
  /** Called when maps cannot load, a plot cannot draw its rows, or the data cannot be made. The blocks show the error in their place. */
  onError?: (error: unknown) => void;
};

export type RenderedDoc = DocControls & {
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
/** An element narrower than this, in pixels, gets the grid layout as one column, as 12 columns have no room for a figure */
const NARROW = 640;
/** The tallest a map is in one column, in pixels: the page around it stays in reach on a phone */
const NARROW_MAP = 420;

/** Whether the grid layout is drawn as one column in an element of this width. A width of 0 is an element not on view. */
export const isNarrow = (width: number): boolean => width > 0 && width < NARROW;

/** Blocks as they are read on the grid: from the top row, left to right. Blocks without a place come last. */
const inReadingOrder = <T extends { block: DocBlock }>(frames: readonly T[]): T[] => {
  const at = ({ block: { place } }: T) => (place ? place.y * 12 + place.x : Infinity);
  return [...frames].sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
};
/** Room between the edge of a card of the grid layout and what it holds, in pixels: top and bottom, left and right */
const PAD = { y: 12, x: 16 };

/** Whether a block of the grid layout is drawn on a card: figures and numbers are, while text and inputs that filter are not */
const isCard = (block: DocBlock): boolean => block.type === "image" || (block.type === "spec" && !["menu", "search", "slider", "range"].includes(String(block.spec.input)));

// The page can set --queria-card, --queria-card-border and --queria-tab-accent to its own colors. A theme that has
// colors of its own for them sets --queria-theme-card and --queria-theme-control on the document.
const styleOf = (tone: Tone): string => {
  const { fg, muted, accent } = TONES[tone];
  const { card } = ROLES[tone];
  const [line, field, credit] = tone === "dark" ? ["#3d3d44", "#35353b", "rgba(23,23,23,.85)"] : ["#e4e4e8", "#ffffff", "rgba(255,255,255,.9)"];
  const border = `var(--queria-card-border,${line})`;
  const control = `var(--queria-theme-control,var(--queria-tab-accent,${accent}))`;
  return `
.queria-doc.queria-${tone} .queria-card{box-sizing:border-box;padding:${PAD.y - 1}px ${PAD.x - 1}px;border:1px solid ${border};border-radius:10px;background:var(--queria-theme-card,var(--queria-card,${card}))}
.queria-doc.queria-${tone} .queria-block-description{margin:-4px 0 8px;font-size:13px;line-height:1.5;color:${muted}}
.queria-doc.queria-${tone} .queria-block-description b{color:${fg};font-weight:600}
.queria-doc.queria-${tone} .queria-card .queria-map{border-radius:6px;overflow:hidden}
.queria-doc.queria-${tone} .maplibregl-ctrl-attrib{background:${credit};color:${muted}}
.queria-doc.queria-${tone} .maplibregl-ctrl-attrib a{color:inherit}
${tone === "dark" ? ".queria-doc.queria-dark .maplibregl-ctrl-attrib-button{filter:invert(1)}" : ""}
.queria-doc.queria-${tone} :is(svg,[class*=-swatches],.queria-legend){-webkit-user-select:none;user-select:none;cursor:default}
.queria-doc.queria-${tone} .queria-tabs{display:flex;flex-wrap:wrap;gap:4px;border-bottom:1px solid ${border}}
.queria-doc.queria-${tone} .queria-tabs button{white-space:nowrap;margin-bottom:-1px;padding:8px 14px;border:0;border-bottom:2px solid transparent;background:none;color:${muted};font:inherit;font-size:15px;cursor:pointer}
.queria-doc.queria-${tone} .queria-tabs button:hover{color:${fg}}
.queria-doc.queria-${tone} .queria-tabs button[aria-selected=true]{border-bottom-color:${control};color:${fg};font-weight:600}
.queria-doc.queria-${tone} .queria-selected{position:sticky;top:var(--queria-sticky-top,0px);z-index:20;display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-height:34px;pointer-events:none}
.queria-doc.queria-${tone} .queria-selected-hint{font-size:13px;color:${muted}}
.queria-doc.queria-${tone} .queria-selected-chip{pointer-events:auto;display:inline-flex;align-items:center;gap:8px;min-height:34px;padding:0 12px;border:1px solid ${control};border-radius:17px;background:var(--queria-theme-card,var(--queria-card,${card}));color:${fg};font:inherit;font-size:14px;font-weight:600;cursor:pointer;box-shadow:0 2px 8px rgb(0 0 0/.12)}
.queria-doc.queria-${tone} .queria-selected-chip span{font-size:17px;font-weight:400;color:${muted}}
.queria-doc.queria-${tone} .input{color-scheme:${tone};font-size:14px}
.queria-doc.queria-${tone} .input label{flex-shrink:0;margin-right:10px;color:${muted}}
.queria-doc.queria-${tone} .input select,.queria-doc.queria-${tone} .input input[type=text]{height:34px;padding:0 10px;border:1px solid ${border};border-radius:8px;background:${field};color:${fg};font:inherit}
.queria-doc.queria-${tone} .input input[type=range]{width:min(260px,50%);margin:0 10px 0 0;vertical-align:middle;accent-color:${control}}
.queria-doc-grid.queria-${tone} .queria-block:not(.queria-card) .input{display:flex;align-items:center;min-height:${ROW_HEIGHT}px}
.queria-doc.queria-${tone} .queria-kpi-value{flex-shrink:0}
.queria-doc-narrow.queria-${tone} .queria-block:not(.queria-card) .input{min-height:44px}
.queria-doc-narrow.queria-${tone} .input select,.queria-doc-narrow.queria-${tone} .input input:is([type=text],[type=range]){flex:1;min-width:0}
.queria-doc-narrow.queria-${tone} .queria-card :has(>.queria-kpi-value~.queria-kpi-value){flex-wrap:wrap;gap:12px 24px}`;
};

/** Add the styles of a tone to the page, or the shadow root, that holds the element. They are added once. */
const addStyles = (el: HTMLElement, tone: Tone): void => {
  const root = el.getRootNode();
  const host = root instanceof ShadowRoot ? root : document.head;
  const id = `queria-doc-${tone}`;
  if (!host.querySelector(`style[data-queria="${id}"]`)) {
    const style = Object.assign(document.createElement("style"), { textContent: styleOf(tone) });
    style.dataset.queria = id;
    host.append(style);
  }
};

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
const frame = (block: DocBlock, text: RenderDocOptions["text"], card: boolean) => {
  const box = div("min-width:0", card ? "queria-block queria-card" : "queria-block");
  box.dataset.block = block.id;
  if (block.title) {
    const h = Object.assign(document.createElement("h3"), { textContent: block.title, className: "queria-block-title" });
    h.style.cssText = "margin:0 0 8px;font-size:15px;font-weight:600";
    box.append(h);
  }
  const described = block.description ? valueSlots(block.description) : [];
  if (block.description) {
    const p = Object.assign(document.createElement("p"), { className: "queria-block-description" });
    p.append(...splitTextValues(block.description, (i) => {
      const b = document.createElement("b");
      b.append(described[i].el);
      return b;
    }));
    box.append(p);
  }
  const body = div("min-width:0");
  box.append(body);
  const written = block.type === "text" ? valueSlots(block.markdown) : [];
  if (block.type === "text") {
    const els = written.map((v) => v.el);
    if (text) text(block.markdown, body, els);
    else Object.assign(body.style, { whiteSpace: "pre-line" }), body.append(...splitTextValues(block.markdown, (i) => els[i]));
  } else if (block.type === "image" && SAFE_SRC.test(block.src)) {
    const img = Object.assign(document.createElement("img"), { src: block.src, alt: block.alt, style: "max-width:100%;height:auto" });
    if (block.width) img.width = block.width;
    if (block.height) img.height = block.height;
    body.append(img);
  }
  return { box, body, values: [...described, ...written] };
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

/** What a click in the spec sets, by the interactors it writes */
const togglesIn = (spec: Spec): string[] =>
  (["plot", "map", "hconcat", "vconcat"] as const).flatMap((k) =>
    Array.isArray(spec[k]) ? spec[k].flatMap((s: Spec) => [...(/^toggle/.test(String(s.select)) ? [String(s.as).replace(/^\$/, "")] : []), ...togglesIn(s)]) : [],
  );

/** The tab a block is shown in: undefined when the document has no tabs */
const tabOf = (doc: Doc, block: DocBlock): string | undefined => (doc.tabs?.length ? (block.tab ?? doc.tabs[0].id) : undefined);

/**
 * Lay out the blocks: in reading order (flow) or on 12 columns (grid), or one when the element is narrow. Tabs show the blocks of one tab at a time, and
 * `onShow` is called when a tab is shown.
 */
const layout = (el: HTMLElement, doc: Doc, { tone, paper, control }: Theme, narrow: boolean, text: RenderDocOptions["text"], onShow: (tab: string) => void) => {
  const grid = doc.layout === "grid";
  const root = div("display:flex;flex-direction:column;gap:16px", `queria-doc queria-doc-${grid ? "grid" : "flow"}${narrow ? " queria-doc-narrow" : ""} queria-${tone}`);
  if (paper) root.style.setProperty("--queria-theme-card", paper);
  if (control) root.style.setProperty("--queria-theme-control", control);
  addStyles(el, tone);
  el.replaceChildren(root);
  const selected = div("", "queria-selected");
  root.append(selected);
  const frames = doc.blocks.map((b) => ({ block: b, ...frame(b, text, grid && isCard(b)) }));
  const tabs = doc.tabs ?? [];
  const panes = new Map<string | undefined, HTMLDivElement>();
  const pane = (tab: string | undefined): HTMLDivElement => {
    let p = panes.get(tab);
    if (!p) {
      p = narrow
        ? div(`display:grid;grid-template-columns:minmax(0,1fr);gap:${GAP}px`)
        : grid
        ? div(`display:grid;grid-template-columns:repeat(12,minmax(0,1fr));grid-auto-rows:${ROW_HEIGHT}px;gap:${GAP}px`)
        : div("display:flex;flex-direction:column;gap:24px");
      panes.set(tab, p);
      root.append(p);
    }
    return p;
  };
  if (tabs.length > 0) {
    const bar = div("", "queria-tabs");
    root.prepend(bar);
    const show = (id: string) => {
      panes.forEach((p, tab) => (p.style.display = tab === undefined || tab === id ? (grid ? "grid" : "flex") : "none"));
      [...bar.children].forEach((b) => b.setAttribute("aria-selected", String((b as HTMLElement).dataset.tab === id)));
    };
    tabs.forEach((t) => {
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: t.title });
      b.dataset.tab = t.id;
      b.setAttribute("role", "tab");
      b.onclick = () => (show(t.id), onShow(t.id));
      bar.append(b);
    });
    tabs.forEach((t) => pane(t.id));
    queueMicrotask(() => show(tabs[0].id));
  }
  (narrow ? inReadingOrder(frames) : frames).forEach(({ block, box }) => {
    const p = pane(tabOf(doc, block));
    if (grid && !narrow && block.place) {
      const { x, y, w, h } = block.place;
      box.style.gridColumn = `${x + 1} / span ${w}`;
      box.style.gridRow = `${y + 1} / span ${h}`;
    }
    p.append(box);
  });
  return { frames, selected };
};

/** The connector of a document drawn without a connection: SQL it still sends, such as a search box's, fails with a clear message. */
const noConnector = {
  query: async ({ type, sql }: { type: string; sql: string }) => {
    if (type === "exec") return undefined;
    throw new Error(`renderDoc needs a connection, a connector or recorded answers to run: ${sql}`);
  },
} as Connector;

export const hasMap = (s: unknown): boolean => {
  if (!s || typeof s !== "object") return false;
  const spec = s as Spec;
  return Array.isArray(spec.map) || spec.input === "queriaMap" ||
    [spec.hconcat, spec.vconcat].some((children) => Array.isArray(children) && children.some(hasMap));
};

// A loader is shared, but each map needs its own element, even within a concatenated view.
const mapRenderer = async ({ loadMap, onError }: RenderDocOptions) => {
  if (!loadMap) return;
  try {
    return (await loadMap()).queriaMap;
  } catch (error) {
    onError?.(error);
    return () => {
      const el = div();
      showError(el, error);
      return el;
    };
  }
};

/**
 * Draw a document into an element. Its data become tables in DuckDB once, and its blocks are drawn by one Mosaic
 * coordinator, so a selection in one block filters the others. With `recorded`, recorded queries are answered without
 * DuckDB; the others go to the connection.
 */
export const renderDoc = async (el: HTMLElement, source: Doc, options: RenderDocOptions = {}): Promise<RenderedDoc> => {
  checkFeatures(source);
  const edges = edgesOf(source.relations, source.data);
  const needsMap = source.blocks.some((block) => block.type === "spec" && hasMap(block.spec));
  if (needsMap && !options.loadMap) throw new Error("Map documents need loadMap: () => import('@queria-io/viz/mosaic-map')");
  const declared = declaredThrough(edges, source.blocks.map((b) => (b.type === "spec" ? b.spec : [])), source.params);
  const { doc, links, through: clicked } = linkDoc(
    declared.length === 0
      ? source
      : {
          ...source,
          params: { ...source.params, ...throughParams(declared, source.params) },
          blocks: source.blocks.map((b) => (b.type === "spec" ? { ...b, spec: withThrough(b.spec, declared) } : b)),
        },
    edges,
  );
  const through = [...declared, ...clicked];
  const style = getComputedStyle(el);
  const tone = options.theme ?? toneOf(style.color);
  const setting = doc.theme ?? options.defaultTheme;
  if (setting !== undefined && !isTheme(setting)) options.onError?.(new Error(`Unknown theme: ${JSON.stringify(setting)}`));
  const theme = themeOf(isTheme(setting) ? setting : options.defaultTheme, tone);
  const font = fontOf(style.fontFamily) ?? "system-ui, sans-serif";
  const locale = options.locale ?? (el.closest("[lang]")?.getAttribute("lang") || undefined);
  const narrow = doc.layout === "grid" && isNarrow(el.clientWidth);
  const { frames, selected } = layout(el, doc, theme, narrow, options.text, (tab) => showTab(tab));
  const root = el.firstElementChild;
  const specs = frames.filter((f): f is typeof f & { block: { type: "spec"; spec: Spec } } => f.block.type === "spec");
  // The numbers in the text are value inputs of the same coordinator, so they change with the views.
  const valueTargets = (f: { values: ReturnType<typeof valueSlots> }) => f.values.flatMap(({ el, spec }) => (spec ? [{ el: el as HTMLElement, spec: withThrough(spec as Spec, declared) }] : []));
  const metadata = options.onMetadata && metadataSlots(doc, options.onMetadata);
  const header = metadata ? valueTargets(metadata) : [];
  const read = [...specs.map((f) => f.block.spec), ...frames.flatMap(valueTargets).map((t) => t.spec), ...header.map((t) => t.spec)];
  // The tabs with something to click that a figure follows, and what the clicks selected
  const passed = new Map(through.map((t) => [t.name, t.source]));
  const followed = new Set([...followedIn(read, { ...doc.params, ...Object.fromEntries([...passed].map(([name, from]) => [name, { include: [`$${from}`] }])) })].filter((n) => !passed.has(n)));
  const clickable = new Set(specs.filter(({ block }) => links.has(block.id) || togglesIn(block.spec).some((n) => followed.has(n))).map(({ block }) => tabOf(doc, block)));
  const line = selectedLine(selected, { locale, selectionLabels: options.selectionLabels });
  // The height left for the figure: the block's rows without the card's room, its title and its description, which can wrap.
  const roomOf = (block: DocBlock, { h }: Place, box: HTMLElement): number => {
    const above = box.querySelector<HTMLElement>(":scope > .queria-block-description");
    const inset = isCard(block) ? 2 * PAD.y : 0;
    const room = h * ROW_HEIGHT + (h - 1) * GAP - inset - (block.title ? 32 : 0);
    // In one column a card grows with what is above and below its figure.
    if (narrow) return block.type === "spec" && Array.isArray(block.spec.map) ? Math.min(room, NARROW_MAP) : room;
    return room - (above ? above.offsetHeight + 4 : 0) - (options.reserve?.(block) ?? 0);
  };
  const target = ({ block, box, body }: (typeof specs)[number]) => {
    const height = doc.layout === "grid" && block.place ? roomOf(block, block.place, box) : null;
    // Numbers have a height of their own: they stand in the middle of the card.
    const numbers = block.spec.input === "kpi" || (Array.isArray(block.spec.hconcat) && block.spec.hconcat.some((s: Spec) => s.input === "kpi"));
    if (height !== null && numbers && !narrow) Object.assign(body.style, { minHeight: `${height}px`, display: "grid", alignItems: "center" });
    return { el: body, title: block.title, link: links.get(block.id), spec: sized(block.spec, body.clientWidth, height) };
  };
  // A tab's blocks are drawn the first time it is shown: the data only its blocks read are not queried until then.
  // They are drawn one at a time, so a block shows as soon as the data it reads are made, while slower data are made.
  const shown = new Set<string | undefined>();
  // The Params are made by the first draw.
  let following = false;
  // Tabs opened before the app has started are drawn once it has.
  let start: (app: DocApp) => void = () => undefined;
  const app = new Promise<DocApp>((resolve) => (start = resolve));
  let drawing = app.then(async (a) => {
    for (const t of header) await a.draw([t]).catch((error: unknown) => options.onError?.(error));
    metadata?.start();
  });
  const showTab = (tab: string | undefined): void => {
    line.show(clickable.has(tab));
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
      if (following) return;
      following = true;
      line.follow(new Map([...a.params].filter(([name]) => followed.has(name))));
    });
  };
  const { arrays, definitions: data } = splitArrays(doc.data ?? {});
  const names = Object.keys(data).filter((name) => data[name].type === "table").concat([...arrays.keys()]);
  const tables = options.recorded?.tables;
  if (tables && (names.length !== Object.keys(tables).length || names.some((name) => !Object.hasOwn(tables, name))))
    throw Error("Recorded tables do not match the document");
  // Replays of different snapshots can coexist on the same page without sharing mutable tables.
  const schema = tables || arrays.size ? privateSchema() : `q_${hashOf(JSON.stringify([usedData(data, [...read, ...through.flatMap((t) => t.reads.map((from) => ({ from })))]), source.params ?? {}]))}`;
  let loaded = false;
  const releaseArrays = () => {
    if (loaded) void options.connection?.releaseSchema?.(schema).catch(console.error);
    loaded = false;
  };
  if (arrays.size && !tables) {
    try {
      if (options.connector) throw Error("Use connection for named arrays in the viewer");
      loaded = true;
      await loadArrays(arrays, options.connection, schema);
    } catch (error) {
      releaseArrays();
      if (root?.parentNode === el) root.remove();
      throw error;
    }
  }
  const live = options.connector ?? (options.connection ? arrowConnector(options.connection, { schema }) : undefined);
  const versions = async () => versionsOf((await options.connection?.sources?.()) ?? []);
  const fresh = !tables && options.recorded && options.connection ? sameVersions(options.recorded.versions, await versions()) : true;
  const open = options.tableConnection ?? (options.connection?.loadTable ? () => options.connection as TableConnection : undefined);
  const restored = tables && open ? tableFallback(tables, schema, open) : undefined;
  const fallback = tables ? restored : live;
  const replay = options.recorded && fresh ? replayConnector(options.recorded.answers, { fallback }) : undefined;
  // A document whose marks are given their rows sends no SQL, and needs no connection.
  const reads = read.some((spec) => fromNames(spec).size > 0);
  if (!replay && !live && reads) throw new Error("renderDoc needs a connection, a connector or recorded answers");
  const base = replay ?? live ?? noConnector;
  const recorder = options.record ? recordingConnector(base) : undefined;
  const connector = recorder ?? base;
  // Only wait after layout has claimed its own root. A later render may replace it.
  const table = !links.size && !edges.length && !through.length ? tableView(doc, read) : undefined;
  const [{ startDoc }, renderMap, renderer] = await Promise.all([
    import("./render.js"),
    needsMap ? mapRenderer(options) : undefined,
    table ?? import("./plot-api.js"),
  ]);
  const wholes = wholesOf(doc.blocks, links, doc.params, through);
  const drawn = startDoc(data, wholes.params, {
    renderMap,
    renderer,
    behind: wholes.behind,
    edges,
    through,
    connector,
    schema,
    tone,
    theme,
    font,
    locale,
    // A map as wide as the page would take every swipe that scrolls it.
    cooperativeGestures: options.cooperativeGestures || narrow,
    mapKey: options.mapKey,
    preferLiteBasemap: options.preferLiteBasemap,
    functions: options.functions,
    onError: options.onError,
    // Records made before queries were kept apart have merged ones.
    consolidate: replay && options.recorded ? hasMerged(options.recorded.answers) : !options.record,
    restored: !!tables,
    canQuery: replay ? (sql) => replay.has(sql) : undefined,
    // Recorded answers are of the first view: once computed data change, the queries go to DuckDB.
    onCompute: () => {
      replay?.live();
      recorder?.stop();
    },
  });
  start(drawn);
  showTab(doc.tabs?.length ? doc.tabs[0].id : undefined);
  const settled = async () => {
    await drawing;
    await drawn.settled();
  };
  const state = controls(root ?? el, source, drawn.params, () => drawing, settled);
  if (Object.values(source.params ?? {}).some(p => p && typeof p === "object" && "clauses" in p)) {
    try {
      await state.api.restore(source);
    } catch (error) {
      state.stop();
      metadata?.stop();
      drawn.finalize();
      restored?.release();
      releaseArrays();
      if (root?.parentNode === el) root.remove();
      throw error;
    }
  }
  return {
    ...state.api,
    params: drawn.params,
    settled,
    recorded: async () => {
      if (recorder) {
        await drawing;
        await drawn.settled();
      }
      const answers = { ...recorder?.answers };
      const result: Recorded = { versions: tables ? options.recorded!.versions : await versions(), answers };
      if (recorder && (tables || (!replay && await drawn.prepareRecording(names)))) {
        const snapshot = tables ?? await recordTables(base, names);
        if (snapshot) {
          result.tables = snapshot;
          if (!tables) result.versions = await versions();
        }
      }
      return result;
    },
    // Sent past the recorder: a query of the page's own, such as a row count, is not part of the document's record.
    query: async (sql) => {
      const { tableFromIPC } = await import("@uwdata/flechette");
      const res = await (base.query as (r: { type: string; sql: string }) => Promise<unknown>)({ type: "arrow", sql });
      return tableFromIPC(bytesOf(res), { useDate: true }).toArray() as Record<string, unknown>[];
    },
    finalize: () => {
      state.stop();
      metadata?.stop();
      drawn.finalize();
      restored?.release();
      releaseArrays();
      // Another document may have been drawn into the element since: leave it there.
      if (root !== null && root.parentNode === el) el.replaceChildren();
    },
  };
};

/**
 * Draw one Mosaic spec with its own data, params and theme, such as a result shown by an AI chat. Same as renderDoc with
 * one block.
 */
export const renderSpec = (el: HTMLElement, spec: Spec, options: RenderDocOptions = {}): Promise<RenderedDoc> => {
  const { data, params, meta: _meta, theme, ...view } = spec;
  return renderDoc(el, { data: (data ?? {}) as Doc["data"], params: (params ?? {}) as Doc["params"], ...(theme !== undefined && { theme: theme as ThemeSetting }), blocks: [{ id: "spec", type: "spec", spec: view }] }, options);
};

// The line that names what the clicks on a document have selected, each with a button that lets it go. It stays on view
// while the page scrolls, so a view that changes off the screen does not go unnoticed.
import { isSelection, type Param, type Selection, type SelectionClause } from "@uwdata/mosaic-core";
import { includedBy } from "./include.js";
import { Passed } from "./relations.js";

/** What selects can say what it selected, such as the name of an area selected by its code */
export type Described = { describe?: () => string | undefined };

/** An input of the document shows what it has set, so the line leaves it out. */
const isInput = (source: unknown): boolean => typeof source === "object" && source !== null && "element" in source;

const textOf = (v: unknown): string =>
  v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "number" ? String(Number(v.toFixed(2))) : v === null ? "null" : String(v);

/** The ends of a range drawn over whole numbers such as years, as the first and the last number inside it */
const within = (range: unknown[]): unknown[] => {
  const [lo, hi] = range;
  return typeof lo === "number" && typeof hi === "number" && Math.floor(hi) > Math.ceil(lo) ? [Math.ceil(lo), Math.floor(hi)] : range;
};

/** Point labels indexed by selection name, column and raw value. */
export type SelectionLabels = Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, string>>>>>>;

/** What a clause holds, in words: the values of the rows selected, or the ends of a range */
export const clauseText = (clause: SelectionClause, labels?: SelectionLabels[string]): string => {
  const said = (clause.source as Described | undefined)?.describe?.();
  if (said) return said;
  const { value } = clause;
  const point = (v: unknown, index: number) => {
    const field = clause.fields[index];
    const column = field?.type === "COLUMN_REF" && "column" in field ? field.column : undefined;
    if (!labels || typeof column !== "string" || !Object.hasOwn(labels, column) || v == null) return textOf(v);
    const values = labels[column];
    return Object.hasOwn(values, String(v)) ? values[String(v)] : textOf(v);
  };
  if (!Array.isArray(value)) return point(value, 0);
  if (clause.meta?.type === "interval") return (Array.isArray(value[0]) ? value : [value]).map((r: unknown[]) => within(r).map(textOf).join(" – ")).join(", ");
  return value.map((row) => (Array.isArray(row) ? row.map(point).join(" ") : point(row, 0))).join(", ");
};

/** The clauses the clicks have set, each once: a Selection holds those of the ones it includes too. */
export const heldBy = (params: ReadonlyMap<string, Param<unknown> | Selection>): SelectionClause[] => {
  const all = [...params.values()].flatMap((p) => (isSelection(p) ? p.clauses : []));
  return all.filter((c, i) => c.value !== null && c.value !== undefined && !isInput(c.source) && !(c.source instanceof Passed) && all.findIndex((d) => d.source === c.source) === i);
};

/** The names in `filterBy`, at any depth of a spec */
const filtersIn = (spec: unknown): string[] =>
  Array.isArray(spec)
    ? spec.flatMap(filtersIn)
    : typeof spec === "object" && spec !== null
      ? Object.entries(spec).flatMap(([k, v]) => (k === "filterBy" && typeof v === "string" ? [v.replace(/^\$/, "")] : filtersIn(v)))
      : [];

/**
 * The params that filter a view of the document, and the ones those include. The page may read the others by itself, for
 * example to show the details of a point of a map: a click on that changes no figure here.
 */
export const followedIn = (specs: readonly unknown[], params: Readonly<Record<string, unknown>> = {}): ReadonlySet<string> => {
  const reach = (names: readonly string[], seen: ReadonlySet<string>): ReadonlySet<string> =>
    names.reduce((all, n) => (all.has(n) ? all : reach(includedBy(params[n]), new Set([...all, n]))), seen);
  return reach(specs.flatMap(filtersIn), new Set());
};

export const selectedLine = (el: HTMLElement, { locale, selectionLabels }: { locale?: string; selectionLabels?: SelectionLabels } = {}) => {
  const ja = locale?.startsWith("ja") ?? false;
  let clickable = false;
  let params: ReadonlyMap<string, Param<unknown> | Selection> = new Map();
  const draw = (): void => {
    const held = heldBy(params);
    el.style.display = clickable || held.length > 0 ? "" : "none";
    const hint = Object.assign(document.createElement("span"), {
      className: "queria-selected-hint",
      textContent: ja ? "グラフの棒や地図を押すと、つながっている図もその部分だけになります" : "Click a bar or an area to see the connected figures for it",
    });
    const chips = held.map((clause) => {
      const matches = selectionLabels && [...params].filter(([name, param]) =>
        Object.hasOwn(selectionLabels, name) && isSelection(param) && param.clauses.includes(clause));
      const text = clauseText(clause, matches?.length === 1 ? selectionLabels?.[matches[0][0]] : undefined);
      const chip = Object.assign(document.createElement("button"), { type: "button", className: "queria-selected-chip", textContent: text });
      chip.setAttribute("aria-label", ja ? `${text} の選択を外す` : `Clear ${text}`);
      chip.append(Object.assign(document.createElement("span"), { textContent: "×", ariaHidden: "true" }));
      chip.addEventListener("click", () => params.forEach((p) => isSelection(p) && p.clauses.includes(clause) && p.reset([clause])));
      return chip;
    });
    el.replaceChildren(...(chips.length > 0 ? chips : clickable ? [hint] : []));
  };
  draw();
  return {
    /** Whether the tab on view has something to click */
    show: (on: boolean): void => {
      clickable = on;
      draw();
    },
    follow: (made: ReadonlyMap<string, Param<unknown> | Selection>): void => {
      params = made;
      made.forEach((p) => isSelection(p) && p.addEventListener("value", draw));
      draw();
    },
  };
};

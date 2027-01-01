// A Selection's first value, written in the spec's params: {"select": "single", "value": {"pref": ["東京都"]}}.
// Mosaic's parser does not read it, so it is taken out before parsing and put in after the views are made. The clause
// comes from no view on the page, so every view, highlights included, follows it until a view sets the Selection.
import { clausePoints, isSelection, type Param, type Selection } from "@uwdata/mosaic-core";

/** The first value of a Selection: the values of each column, row by row */
export type SelectionValue = Readonly<Record<string, unknown>>;

const isValued = (p: unknown): p is { select: string; value: SelectionValue } =>
  typeof p === "object" && p !== null && "select" in p && "value" in p && typeof p.value === "object" && p.value !== null;

/** The params without the values of their Selections, and those values by name */
export const splitValues = (params: Readonly<Record<string, unknown>>): { params: Record<string, unknown>; values: Record<string, SelectionValue> } => {
  const values = Object.fromEntries(Object.entries(params).flatMap(([name, p]) => (isValued(p) ? [[name, p.value]] : [])));
  const rest = Object.fromEntries(
    Object.entries(params).map(([name, p]) => {
      if (!p || typeof p !== "object" || !("select" in p)) return [name, p];
      // Multiple clauses need the rendered interactors and are restored by renderDoc.
      return [name, Object.fromEntries(Object.entries(p).filter(([k]) => k !== "clauses" && !(k === "value" && isValued(p))))];
    }),
  );
  return { params: rest, values };
};

/** The rows of a value: {"a": [1, 2], "b": ["x", "y"]} is [[1, "x"], [2, "y"]] */
export const valueRows = (value: SelectionValue): unknown[][] => {
  const columns = Object.values(value).map((v) => (Array.isArray(v) ? v : [v]));
  const n = Math.max(0, ...columns.map((c) => c.length));
  return Array.from({ length: n }, (_, i) => columns.map((c) => c[i]));
};

/**
 * Put the values into the Selections made from the spec. A single Selection replaces the value with the first clause a
 * view sets; the others keep the clause of every source, so the value is taken out once another source updates them.
 */
export const setValues = (active: ReadonlyMap<string, Param<unknown> | Selection>, values: Readonly<Record<string, SelectionValue>>, signal?: AbortSignal): void => {
  Object.entries(values).forEach(([name, value]) => {
    const selection = active.get(name);
    if (!selection || !isSelection(selection)) return;
    const source = { reset: () => undefined };
    const initial = clausePoints(Object.keys(value), valueRows(value), { source });
    selection.update(initial);
    if (selection.single) return;
    // The value event carries the selected value, which can be undefined on reset.
    const drop = (): void => {
      if (selection.active?.source === source) return;
      remove();
      if (selection.clauses.includes(initial)) selection.update({ ...initial, value: null, predicate: null });
    };
    const remove = () => {
      selection.removeEventListener("value", drop);
      signal?.removeEventListener("abort", remove);
    };
    selection.addEventListener("value", drop);
    signal?.addEventListener("abort", remove, { once: true });
  });
};

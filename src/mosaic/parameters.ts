import { prepareClauses, resetSelection, saveClauses } from "./clauses.js";
import { isSelection, type Param, type Selection } from "@uwdata/mosaic-core";
import { includedBy } from "./include.js";
import { setValues, valueRows } from "./selection-value.js";

type Scalar = string | number | boolean | null;
/** Parallel columns of points. Values at the same index belong to the same point. */
export type PointValues = Readonly<Record<string, Scalar | readonly Scalar[]>>;

export type SelectionControls = {
  select(name: string, points: PointValues): Promise<void>;
  clear(name?: string): Promise<void>;
  setParam(name: string, value: Scalar): Promise<void>;
  /** The callback receives the changed parameter's name. Returns an unsubscribe function. */
  subscribe(listener: (name: string) => void): () => void;
};

const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const scalar = (v: unknown): v is Scalar => v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));

function pointsOf(name: string, value: unknown): PointValues {
  if (!object(value) || !Object.keys(value).length) throw Error(`Expected columns for selection "${name}"`);
  const rows = valueRows(value);
  if (!rows.length || Object.keys(value).some(k => !k) || rows.some(row => !row.every(scalar)))
    throw Error(`Expected equally sized, nonempty columns of JSON scalars for "${name}"`);
  return value as PointValues;
}

function readPoints(name: string, selection: Selection): PointValues | undefined {
  const clauses = selection.clauses.filter(c => c.predicate != null);
  if (!clauses.length) return;
  const [{ meta, fields, value }] = clauses;
  const keys = fields?.map(field => (field as { column?: string }).column);
  const unsupported = () => Error(`Cannot snapshot "${name}": expected one point clause on named columns`);
  if (clauses.length !== 1 || meta?.type !== "point" || !keys?.length || keys.some(k => !k) || new Set(keys).size !== keys.length)
    throw unsupported();
  const rows = Array.isArray(value) ? value : [[value]];
  if (!rows.every(row => Array.isArray(row) && row.length === keys.length)) throw unsupported();
  return pointsOf(name, Object.fromEntries(keys.map((key, i) => [key, rows.map(row => row[i])])));
}

type Active = ReadonlyMap<string, Param<unknown> | Selection>;
type Wait = () => Promise<void>;
export type ParameterState = { params: Record<string, unknown> };

export function bindParams(declared: Readonly<Record<string, unknown>>, active: Active, ready: Wait, settled: Wait, signal: AbortSignal, root: Element) {
  // Only named inputs, never synthetic filters or downstream combinations.
  const entries = Object.entries(declared).filter(([, p]) => !includedBy(p).length);
  function check() {
    if (signal.aborted) throw Error("This view has been finalized");
  }
  function get(name: string) {
    check();
    const p = active.get(name);
    if (!p || !entries.some(([key]) => key === name)) throw Error(`Unknown or inactive parameter "${name}"`);
    return p;
  }
  function change(name: string, selection: boolean, value: unknown) {
    const p = get(name);
    if (isSelection(p)) {
      if (!selection) throw Error(`Expected a selection for "${name}"`);
      const points = value === undefined ? undefined : structuredClone(pointsOf(name, value));
      return () => {
        // A single selection already replaces the previous source in one update.
        if (!points || !p.single) resetSelection(root, p);
        if (points) setValues(active, { [name]: points }, signal);
      };
    }
    if (selection || !scalar(value)) throw Error(`Expected a scalar parameter for "${name}"`);
    return () => p.update(value);
  }
  return { declared, active, entries, ready, settled, change, check, signal, root };
}

type Binding = ReturnType<typeof bindParams>;

export function selectionControls(binding: Binding): SelectionControls {
  const { entries, active, ready, settled, change, check, signal } = binding;
  const listeners = new Set<(name: string) => void>();
  const remove: (() => void)[] = [];
  let listening = false;
  function listen() {
    if (signal.aborted || listening || !listeners.size) return;
    listening = true;
    for (const [name] of entries) {
      const p = active.get(name);
      if (!p) continue;
      // Replacement may emit both reset and update. Report the final value once per frame.
      let pending = false;
      const notify = () => {
        if (pending) return;
        pending = true;
        const flush = () => {
          pending = false;
          if (!signal.aborted) for (const listener of listeners) listener(name);
        };
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(flush);
        else setTimeout(flush, 0);
      };
      p.addEventListener("value", notify);
      remove.push(() => p.removeEventListener("value", notify));
    }
  }
  signal.addEventListener("abort", () => {
    listeners.clear();
    remove.splice(0).forEach(off => off());
  }, { once: true });
  return {
    async select(name, points) {
      await ready();
      if (points === undefined) throw Error("Use clear to remove a selection");
      change(name, true, points)();
      await settled();
    },
    async clear(name) {
      await ready();
      check();
      const names = name === undefined ? entries.map(([key]) => key).filter(key => isSelection(active.get(key))) : [name];
      for (const key of names) change(key, true, undefined)();
      await settled();
    },
    async setParam(name, value) {
      await ready();
      change(name, false, value)();
      await settled();
    },
    subscribe(listener) {
      check();
      listeners.add(listener);
      if (active.size) listen();
      else void ready().then(listen);
      return () => { listeners.delete(listener); };
    },
  };
}

export function stateControls(binding: Binding) {
  const { declared, entries, active, ready, settled, change, check, root } = binding;
  return {
    snapshot() {
      check();
      const params = { ...declared };
      for (const [name, def] of entries) {
        const p = active.get(name);
        if (!p) continue;
        if (isSelection(p)) {
          const clauses = p.clauses.filter(c => c.predicate != null);
          const initial = { ...(object(def) ? def : {}) };
          delete initial.value;
          delete initial.clauses;
          if (clauses.length === 1 && clauses[0].meta?.type === "point") initial.value = readPoints(name, p);
          else if (clauses.length) initial.clauses = saveClauses(root, p, clauses);
          params[name] = initial;
        } else {
          if (!scalar(p.value)) throw Error(`Cannot snapshot non-scalar parameter "${name}"`);
          params[name] = object(def) ? { ...def, value: p.value } : p.value;
        }
      }
      return structuredClone({ params });
    },
    async restore(saved: Partial<ParameterState>) {
      await ready();
      check();
      const params = saved.params ?? {};
      if (Object.values(params).some(p => object(p) && "clauses" in p)) {
        await settled();
        check();
      }
      // Validate the whole change before replacing any current selections.
      const changes = entries.map(([name, def]) => {
        if (!Object.hasOwn(params, name)) throw Error(`Missing parameter "${name}"`);
        const input = params[name];
        const selection = object(def) && "select" in def && def.select !== "value";
        if (selection && (!object(input) || input.select !== def.select))
          throw Error(`Incompatible selection "${name}"`);
        if (selection && object(input) && "clauses" in input) {
          const p = active.get(name);
          if (!p || !isSelection(p) || "value" in input) throw Error(`Invalid clauses for "${name}"`);
          return prepareClauses(root, p, input.clauses);
        }
        return change(name, selection, object(input) ? input.value : input);
      });
      changes.forEach(apply => apply());
      await settled();
    },
  };
}

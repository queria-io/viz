import { isSelection, type Param, type Selection } from "@uwdata/mosaic-core";
import type { Doc } from "./doc.js";
import { includedBy } from "./include.js";
import { setValues, valueRows } from "./selection-value.js";

type Scalar = string | number | boolean | null;
/** Parallel columns of points. Values at the same index belong to the same point. */
export type PointValues = Readonly<Record<string, Scalar | readonly Scalar[]>>;

export type DocControls = {
  select(name: string, points: PointValues): Promise<void>;
  clear(name?: string): Promise<void>;
  setParam(name: string, value: Scalar): Promise<void>;
  /** The callback receives the changed parameter's name. Returns an unsubscribe function. */
  subscribe(listener: (name: string) => void): () => void;
  /** A new document with the current declared values as its initial values. */
  snapshot(): Doc;
  /** Apply only the parameters of a snapshot of the same document. */
  restore(saved: Pick<Doc, "params">): Promise<void>;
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

export function controls(doc: Doc, active: ReadonlyMap<string, Param<unknown> | Selection>, ready: () => Promise<void>, settled: () => Promise<void>) {
  // Only the author's named inputs, not synthetic relation filters or downstream combinations.
  const entries = Object.entries(doc.params ?? {}).filter(([, p]) => !includedBy(p).length);
  const listeners = new Set<(name: string) => void>();
  const remove: (() => void)[] = [];
  let closed = false;
  let listening = false;
  function listen() {
    if (closed || listening || !listeners.size) return;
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
          if (!closed) for (const listener of listeners) listener(name);
        };
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(flush);
        else setTimeout(flush, 0);
      };
      p.addEventListener("value", notify);
      remove.push(() => p.removeEventListener("value", notify));
    }
  }
  function check() {
    if (closed) throw Error("This document has been finalized");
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
        if (p.clauses.length && (!points || !p.single)) p.reset();
        if (points) setValues(active, { [name]: points });
      };
    }
    if (selection || !scalar(value)) throw Error(`Expected a scalar parameter for "${name}"`);
    return () => p.update(value);
  }
  const api: DocControls = {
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
    snapshot() {
      check();
      const params = { ...doc.params };
      for (const [name, def] of entries) {
        const p = active.get(name);
        if (!p) continue;
        if (isSelection(p)) {
          const value = readPoints(name, p);
          const initial = { ...(object(def) ? def : {}) };
          delete initial.value;
          if (value) initial.value = value;
          params[name] = initial;
        } else {
          if (!scalar(p.value)) throw Error(`Cannot snapshot non-scalar parameter "${name}"`);
          params[name] = object(def) ? { ...def, value: p.value } : p.value;
        }
      }
      return structuredClone({ ...doc, params });
    },
    async restore(saved) {
      await ready();
      check();
      const params = saved.params ?? {};
      // Validate the whole change before replacing any current selections.
      const changes = entries.map(([name, def]) => {
        if (!Object.hasOwn(params, name)) throw Error(`Missing parameter "${name}"`);
        const input = params[name];
        if (object(def) && "select" in def && (!object(input) || input.select !== def.select))
          throw Error(`Incompatible selection "${name}"`);
        return change(name, object(def) && "select" in def, object(input) ? input.value : input);
      });
      changes.forEach(apply => apply());
      await settled();
    },
  };
  return {
    api,
    stop() {
      closed = true;
      listeners.clear();
      remove.splice(0).forEach(off => off());
    },
  };
}

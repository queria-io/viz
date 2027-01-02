import { bindParams, selectionControls, stateControls, type SelectionControls } from "./mosaic/parameters.js";
import { dropReplaced, includedBy } from "./mosaic/include.js";
import { edgesOf, followThrough, originsOf, type Relation, type Through } from "./mosaic/relations.js";
import type { renderSpec, Spec, SpecExtension } from "./spec.js";

export type { PointValues, ParameterState, SelectionControls } from "./mosaic/parameters.js";
export type { Relation };

type View = Awaited<ReturnType<typeof renderSpec>>;
type Binding = ReturnType<typeof bindParams>;
const bindings = new WeakMap<View, Binding>();
const actions = new WeakMap<View, SelectionControls>();

// A relation plan can install this before the first API call. Never relay twice.
const tracked = new WeakSet<AbortSignal>();
function trackIncludes(active: Parameters<typeof dropReplaced>[0], declared: Readonly<Record<string, unknown>>, signal: AbortSignal) {
  if (tracked.has(signal)) return;
  dropReplaced(active, declared, signal);
  tracked.add(signal);
}

function binding(view: View) {
  if (view.signal.aborted) throw Error("This view has been finalized");
  const existing = bindings.get(view);
  if (existing) return existing;
  trackIncludes(view.params, view.declared, view.signal);
  const result = bindParams(view.declared, view.params, async () => {}, view.settled, view.signal, view.element);
  bindings.set(view, result);
  return result;
}

/** Select, clear, set scalar params and observe changes on a mounted spec. */
export function selections(view: View): SelectionControls {
  const params = binding(view);
  const api = actions.get(view) ?? selectionControls(params);
  actions.set(view, api);
  return api;
}

/** Save just the declared parameters. Restore only into a compatible mounted spec. */
export function state(view: View) {
  return stateControls(binding(view));
}

type Row = Record<string, unknown>;
const object = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);

/** Route filterBy across related tables. Name origins explicitly for API-only selections. */
export function relations(edges: readonly Relation[], origins: Readonly<Record<string, string>> = {}): SpecExtension {
  // A connector may already have the tables, so they need not occur in spec.data.
  const names = new Set(edges.flatMap(e => [e.from, e.to]));
  if (names.has("")) throw Error("Expected nonempty relation table names");
  const graph = edgesOf(edges, Object.fromEntries([...names].map(name => [name, true])));
  return {
    kind: "relations",
    prepare(spec, strict = false) {
      // /datasets requires a verified route even for names absent from the graph.
      const scoped = (table: string) => names.has(table) || (strict && Object.hasOwn(spec.data ?? {}, table));
      const declared: Row = spec.params ?? {};
      const params = { ...declared };
      const through: Through[] = [];
      const routes = new Map<string, string>();
      const sources = new Map(Object.entries(origins));
      for (const [source, from] of Object.entries(origins)) {
        const p = declared[source];
        if (!scoped(from) || !object(p) || !p.select || p.select === "value" || includedBy(p).length)
          throw Error(`Invalid selection origin "${source}" on "${from}"`);
      }
      // Compile only requested filters. A combined selection may take its
      // region and year from different tables. Translate each before combining.
      function route(source: string, to: string, path: string[] = []): string {
        const key = JSON.stringify([source, to]);
        const prior = routes.get(key);
        if (prior) return prior;
        if (path.includes(source)) throw Error(`Cyclic selection include: ${source}`);
        const def = declared[source];
        if (!object(def) || !def.select || def.select === "value") return source;
        const children = includedBy(def);
        const refs = children.map(child => route(child, to, [...path, source]));
        const name = () => {
          let id = `viz_link_${routes.size}`;
          while (Object.hasOwn(params, id)) id += "_";
          routes.set(key, id);
          return id;
        };
        if (children.length) {
          if (refs.every((ref, i) => ref === children[i])) return source;
          const id = name();
          params[id] = { ...def, include: refs.map(ref => "$" + ref) };
          return id;
        }
        if (!sources.has(source)) {
          const candidates = originsOf(source, [spec]);
          if (candidates.size > 1) throw Error(`Specify the origin table for selection "${source}"`);
          const [origin] = candidates;
          if (origin) sources.set(source, origin);
        }
        const from = sources.get(source);
        if (from === to || (!strict && (!from || !names.has(from)))) return source;
        // A derived selection with no path stays empty. In particular, do not
        // forward a predicate merely because its column exists on both tables.
        if (!from && Object.keys(spec.data ?? {}).length <= 1) return source;
        const id = name();
        params[id] = strict ? { select: def.select } : { ...def };
        if (from) through.push({ name: id, source, from, to, reads: [] });
        return id;
      }
      function visit(node: unknown): unknown {
        if (!object(node)) return node;
        const out = { ...node };
        if (typeof node.from === "string" && (strict || names.has(node.from)) && typeof node.filterBy === "string" && node.filterBy.startsWith("$"))
          out.filterBy = "$" + route(node.filterBy.slice(1), node.from);
        for (const key of ["vconcat", "hconcat", "plot"]) {
          if (Array.isArray(node[key])) out[key] = node[key].map(visit);
        }
        if ("mark" in node && object(node.data)) out.data = visit(node.data);
        return out;
      }
      const root = strict || names.size ? visit(spec) as Spec : spec;
      return {
        spec: { ...root, params } as Spec,
        connect(active, signal) {
          trackIncludes(active, params, signal);
          followThrough(active, graph, through, signal);
        },
      };
    },
  };
}

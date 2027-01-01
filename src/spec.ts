import type { TableConnection } from "./connection.js";
import { loadArrays, privateSchema, splitArrays } from "./mosaic/arrays.js";
import { arrowConnector } from "./mosaic/connection.js";
import { InlineCoordinator } from "./mosaic/inline.js";
import type { Coordinator, Connector } from "@uwdata/mosaic-core";
import { astToDOM, parseSpec, type Spec } from "@uwdata/mosaic-spec";
import { createAPIContext } from "@uwdata/vgplot";
import { compose, type SpecExtension } from "./mosaic/extensions.js";
import { checkFeatures } from "./mosaic/features.js";
import { FORMAT_KEY, isFormat } from "./mosaic/formats.js";
import { keepLinks } from "./mosaic/href.js";
import { settle } from "./mosaic/settle.js";

export type { Spec, SpecExtension };

type CoordinatorOptions = NonNullable<ConstructorParameters<typeof Coordinator>[1]>;

export type RenderSpecOptions = Pick<CoordinatorOptions, "preagg" | "consolidate"> & {
  extensions?: readonly SpecExtension[];
  /** Omit for inline rows. Never fall back to Mosaic's default REST server. */
  connector?: Connector;
  /** Alternative to connector. Named row arrays require loadTable. */
  connection?: Pick<TableConnection, "arrow"> & Partial<TableConnection>;
  /** Base URL for relative data files in this spec. */
  baseURL?: string;
};

const offline: Connector = {
  async query(): Promise<never> {
    throw new Error("Supply a Mosaic connector to run SQL in /spec");
  },
};

// Plot resolves tick formats asynchronously. Fail before a bad format leaves a
// pending draw. Only inspect view and mark options, never inline data rows.
function checkFormats(node: object) {
  for (const [key, value] of Object.entries(node)) {
    if (FORMAT_KEY.test(key) && isFormat(value)) {
      throw new Error(`Use numberFormats() or @queria-io/viz/viewer for the Queria format "${value}"`);
    }
    if ((key === "plot" || key === "hconcat" || key === "vconcat") && Array.isArray(value)) {
      for (const part of value) if (part && typeof part === "object") checkFormats(part);
    }
    if (key === "plotDefaults" && value) checkFormats(value);
  }
}

/** Render a trusted Mosaic specification without a dashboard, theme or input overrides. */
export async function renderSpec(el: HTMLElement, source: Spec, { extensions = [], connector, connection, baseURL, preagg, consolidate }: RenderSpecOptions = {}) {
  if (connection && connector) throw Error("Pass either connection or connector, not both");
  checkFeatures(source);
  const links = extensions.filter(e => e.kind === "relations");
  if (links.length > 1) throw Error("Pass all relations in one relations() extension");
  const plan = links[0]?.prepare(source);
  const input = plan?.spec ?? source;
  const { spec, mount } = extensions.length ? compose(input, extensions, el) : { spec: input };
  checkFormats(spec);
  const { arrays, definitions } = splitArrays(spec.data ?? {});
  if (arrays.size && !connector && !connection) throw Error("Named arrays require a connection or Mosaic connector");
  const load = arrays.size > 0 && !!connection;
  const ast = parseSpec(load ? { ...spec, data: definitions } : spec);
  const lifecycle = new AbortController();
  if (connection && preagg?.schema === "") throw Error("Expected a non-empty schema name");
  const owned = connection && preagg?.schema == null;
  const schema = owned ? privateSchema() : preagg?.schema;
  const db = connection ? arrowConnector(connection, { schema }) : connector ?? offline;
  const coordinator = new InlineCoordinator(db, { logger: null, preagg: { ...preagg, schema }, consolidate });
  const release = () => {
    if (lifecycle.signal.aborted) return;
    lifecycle.abort();
    coordinator.clear();
    if (owned && schema) void connection.releaseSchema?.(schema).catch(console.error);
  };
  try {
    if (load && schema) await loadArrays(arrays, connection, schema);
    const table = extensions.find((e) => e.kind === "table");
    const api = createAPIContext({
      coordinator,
      extensions: table ? {
        table: (options: Parameters<typeof table.create>[1]) =>
          table.create(coordinator, options, el.closest("[lang]")?.getAttribute("lang") || undefined),
      } : {},
    });
    const { element, params } = await astToDOM(ast, { api, baseURL });
    plan?.connect(params, lifecycle.signal);
    const restore = mount?.(element);
    const stop = keepLinks(element);
    el.replaceChildren(element);
    return {
      params,
      element,
      declared: source.params ?? {},
      signal: lifecycle.signal,
      settled: () => settle(coordinator),
      finalize() {
        release();
        stop();
        restore?.();
        if (element.parentNode === el) element.remove();
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}

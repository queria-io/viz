import { Coordinator, type Connector } from "@uwdata/mosaic-core";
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
export async function renderSpec(el: HTMLElement, source: Spec, { extensions = [], connector, baseURL, preagg, consolidate }: RenderSpecOptions = {}) {
  checkFeatures(source);
  const links = extensions.filter(e => e.kind === "relations");
  if (links.length > 1) throw Error("Pass all relations in one relations() extension");
  const plan = links[0]?.prepare(source);
  const input = plan?.spec ?? source;
  const { spec, mount } = extensions.length ? compose(input, extensions, el) : { spec: input };
  checkFormats(spec);
  const ast = parseSpec(spec);
  const lifecycle = new AbortController();
  const coordinator = new Coordinator(connector ?? offline, { logger: null, preagg, consolidate });
  try {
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
        lifecycle.abort();
        stop();
        restore?.();
        coordinator.clear();
        if (element.parentNode === el) element.remove();
      },
    };
  } catch (error) {
    lifecycle.abort();
    coordinator.clear();
    throw error;
  }
}

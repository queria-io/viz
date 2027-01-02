import type { Coordinator, Param, Selection } from "@uwdata/mosaic-core";
import type { TableOptions } from "./table.js";
import type { Spec } from "@uwdata/mosaic-spec";
import type { Roles } from "../render/themes.js";

type View = Record<string, unknown>;
export type Plot = View & { plot: unknown[] };

type Context = { dynamicInk?: boolean; tone?: "light" | "dark"; roles?: Roles; locale?: string };
export type SpecExtension =
  | { kind: "relations"; prepare: (spec: Spec, strict?: boolean) => {
      spec: Spec;
      connect: (params: ReadonlyMap<string, Param<unknown> | Selection>, signal: AbortSignal) => void;
    } }
  | { kind: "width" }
  | { kind: "table"; create: (coordinator: Coordinator, options: TableOptions, locale?: string) => HTMLElement }
  | { kind: "axes"; apply: (plot: Plot, context: Context) => Plot }
  | { kind: "order"; apply: (plot: Plot, context: Context) => Plot }
  | { kind: "contrast"; mount: (element: Element, context: Context) => () => void }
  | { kind: "tips"; mount: (element: Element) => () => void; apply: (plot: Plot, context: Context) => Plot }
  | { kind: "legends"; apply: (plot: Plot) => Plot; mount: (element: Element) => () => void }
  | { kind: "theme"; tone?: "light" | "dark"; roles: Roles; apply: (plot: Plot) => Plot }
  | { kind: "labels"; apply: (plot: Plot, context: Context) => Plot }
  | { kind: "numbers"; locale?: string; apply: (plot: Plot, context: Context) => Plot; defaults: (attributes: View) => View }
  | { kind: "margins"; mount: (element: Element) => () => void };

function safeLocale(lang: string): string[] {
  try {
    return Intl.getCanonicalLocales(lang);
  } catch {
    return [];
  }
}

const object = (v: unknown): v is View => typeof v === "object" && v !== null && !Array.isArray(v);

// Resolve by kind so label formatting sees the original format names even when
// numberFormats() appears first. Do not descend into data rows or SQL definitions.
export function compose(spec: Spec, extensions: readonly SpecExtension[], host: HTMLElement) {
  const theme = extensions.find((e) => e.kind === "theme");
  const labels = extensions.find((e) => e.kind === "labels");
  const numbers = extensions.find((e) => e.kind === "numbers");
  const margins = extensions.find((e) => e.kind === "margins");
  const legends = extensions.find((e) => e.kind === "legends");
  const axes = extensions.find((e) => e.kind === "axes");
  const order = extensions.find((e) => e.kind === "order");
  const contrast = extensions.find((e) => e.kind === "contrast");
  const tips = extensions.find((e) => e.kind === "tips");
  const width = extensions.some((e) => e.kind === "width") ? host.clientWidth : 0;
  const lang = axes || tips ? host.closest("[lang]")?.getAttribute("lang") : undefined;
  const locale = numbers?.locale ?? (lang ? safeLocale(lang)[0] : undefined);
  const context = { dynamicInk: !!contrast, roles: theme?.roles, tone: theme?.tone, locale };
  const mount = (element: Element) => {
    const resetInk = contrast?.mount(element, context);
    const resetTips = tips?.mount(element);
    const resetMargins = margins?.mount(element);
    const resetLegends = legends?.mount(element);
    return () => {
      resetLegends?.();
      resetMargins?.();
      resetTips?.();
      resetInk?.();
    };
  };
  if (!theme && !labels && !numbers && !legends && !axes && !order && !tips && !width) return { spec, mount };
  const defaults = spec.plotDefaults;
  function visit(node: unknown): unknown {
    if (!object(node)) return node;
    if (Array.isArray(node.plot)) {
      let plot: Plot = { ...defaults, ...node, plot: node.plot };
      if (width > 0 && Object.is(node, spec) && !("width" in plot)) plot.width = width;
      if (axes) plot = axes.apply(plot, context);
      if (order) plot = order.apply(plot, context);
      if (legends) plot = legends.apply(plot);
      if (tips) plot = tips.apply(plot, context);
      if (theme) plot = theme.apply(plot);
      if (labels) plot = labels.apply(plot, context);
      return numbers ? numbers.apply(plot, context) : plot;
    }
    if (Array.isArray(node.hconcat)) return { ...node, hconcat: node.hconcat.map(visit) };
    if (Array.isArray(node.vconcat)) return { ...node, vconcat: node.vconcat.map(visit) };
    return node;
  }
  const view = visit(spec) as Spec;
  return { spec: defaults && numbers ? { ...view, plotDefaults: numbers.defaults({ ...defaults }) } : view, mount };
}

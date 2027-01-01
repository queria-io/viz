import type { Spec } from "@uwdata/mosaic-spec";
import type { Roles } from "../render/themes.js";

type View = Record<string, unknown>;
export type Plot = View & { plot: unknown[] };

type Context = { roles?: Roles; locale?: string };
export type SpecExtension =
  | { kind: "theme"; roles: Roles; apply: (plot: Plot) => Plot }
  | { kind: "labels"; apply: (plot: Plot, context: Context) => Plot }
  | { kind: "numbers"; locale?: string; apply: (plot: Plot) => Plot; defaults: (attributes: View) => View }
  | { kind: "margins"; mount: (element: Element) => () => void };

const object = (v: unknown): v is View => typeof v === "object" && v !== null && !Array.isArray(v);

// Resolve by kind so label formatting sees the original format names even when
// numberFormats() appears first. Do not descend into data rows or SQL definitions.
export function compose(spec: Spec, extensions: readonly SpecExtension[]) {
  const theme = extensions.find((e) => e.kind === "theme");
  const labels = extensions.find((e) => e.kind === "labels");
  const numbers = extensions.find((e) => e.kind === "numbers");
  const margins = extensions.find((e) => e.kind === "margins");
  if (!theme && !labels && !numbers) return { spec, mount: margins?.mount };
  const defaults = spec.plotDefaults;
  function visit(node: unknown): unknown {
    if (!object(node)) return node;
    if (Array.isArray(node.plot)) {
      let plot: Plot = { ...defaults, ...node, plot: node.plot };
      if (theme) plot = theme.apply(plot);
      if (labels) plot = labels.apply(plot, { roles: theme?.roles, locale: numbers?.locale });
      return numbers ? numbers.apply(plot) : plot;
    }
    if (Array.isArray(node.hconcat)) return { ...node, hconcat: node.hconcat.map(visit) };
    if (Array.isArray(node.vconcat)) return { ...node, vconcat: node.vconcat.map(visit) };
    return node;
  }
  const view = visit(spec) as Spec;
  return { spec: defaults && numbers ? { ...view, plotDefaults: numbers.defaults({ ...defaults }) } : view, mount: margins?.mount };
}

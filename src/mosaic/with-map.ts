// The main entry keeps its built-in map support. The viewer does not import a map implementation.
import { renderDoc as drawDoc, renderSpec as drawSpec, type RenderDocOptions } from "./doc.js";
export type { Doc, RenderDocOptions } from "./doc.js";

const withMap = (options?: RenderDocOptions): RenderDocOptions => ({
  ...options,
  loadMap: options?.loadMap ?? (() => import("../mosaic-map/map.js")),
});

export const renderDoc: typeof drawDoc = (el, doc, options) => drawDoc(el, doc, withMap(options));
export const renderSpec: typeof drawSpec = (el, spec, options) => drawSpec(el, spec, withMap(options));

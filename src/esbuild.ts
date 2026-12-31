import type { Plugin } from "esbuild";
import { extensions, featuresOf } from "./mosaic/features.js";
export { featuresOf, type Features } from "./mosaic/features.js";

// Plot utilities for scales, interpolation, selections and pointers plus
// the frame and grids added by Queria themes. Import only public exports.
const base = [
  "plot",
  "scale",
  "interpolatorBarycentric",
  "interpolateNearest",
  "interpolatorRandomWalk",
  "selectFirst",
  "selectLast",
  "selectMinX",
  "selectMinY",
  "selectMaxX",
  "selectMaxY",
  "pointer",
  "pointerX",
  "pointerY",
  "frame",
  "gridX",
  "gridY",
];

/** Specialize one browser build. Pass all documents that can share the bundle together. */
export function specBundle(source: Parameters<typeof featuresOf>[0]): Plugin {
  const plan = featuresOf(source);
  return {
    name: "queria-viz",
    setup(build) {
      if (plan.fallback.length) return;
      const options = build.initialOptions;
      if (options.define?.__QUERIA_VIZ_PLAN__) throw Error("Use one specBundle with all documents");
      options.define = { ...options.define, __QUERIA_VIZ_PLAN__: JSON.stringify(plan) };
      for (const key of extensions) {
        if (!plan.inputs.includes(key)) options.define["__QUERIA_OMIT_" + key.toUpperCase() + "__"] = "true";
      }
      const names = [...new Set([...base, ...plan.marks])];
      // Scope the facade to Mosaic. Application code can still import arbitrary Plot exports.
      build.onResolve({ filter: /^@observablehq\/plot$/, namespace: "file" }, (args) => {
        if (!args.importer.replaceAll("\\", "/").includes("/@uwdata/mosaic-plot/")) return;
        return { path: args.resolveDir, namespace: "queria-plot" };
      });
      build.onLoad({ filter: /.*/, namespace: "queria-plot" }, (args) => ({
        contents: "export { " + names.join(", ") + ' } from "@observablehq/plot";',
        resolveDir: args.path,
      }));
    },
  };
}

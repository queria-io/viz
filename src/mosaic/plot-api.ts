// Load the spec compiler and Plot together for views that need them.
export { astToDOM, parseSpec } from "@uwdata/mosaic-spec";
export { createAPIContext } from "@uwdata/vgplot";
export { DocCoordinator } from "./lines.js";
export { linkPlot } from "./focus.js";
import type { Tone } from "../render/look.js";
import { fitMargins } from "./fit.js";
import { focusOnClick, markClickable, showWholes } from "./focus.js";

/** Only documents install click and background selection handling. */
export const fitPlots = (root: Element, { tone = "light", onError }: { tone?: Tone; onError?: (error: unknown) => void }) =>
  fitMargins(root, {
    prepare: (plot) => focusOnClick(plot, tone),
    after: (plot) => {
      showWholes(plot);
      markClickable(plot);
    },
    onError,
  });

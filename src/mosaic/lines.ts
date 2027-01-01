// Mosaic thins the points of long lines and areas in SQL, by the width of the plot and the pixels of the screen. The SQL
// then differs from screen to screen, and an answer recorded on one is not found on another. Thin them for one width instead.
import { InlineCoordinator } from "./inline.js";
import type { MosaicClient } from "@uwdata/mosaic-core";
import { ConnectedMark } from "@uwdata/mosaic-plot";

/** The width, in pixels, that lines are thinned for: at least as wide as a plot across the page */
const WIDTH = 1200;

type Query = (this: ConnectedMark, filter?: unknown[]) => unknown;

// A document can share a page with native Mosaic plots. Only adapt its own clients.
export class DocCoordinator extends InlineCoordinator {
  override connect(client: MosaicClient) {
    if (client instanceof ConnectedMark && !client.hasOwnData()) {
      const query = client.query as Query;
      const steady: Query = function (filter) {
        // Mosaic multiplies the size by the pixel ratio and rounds it up.
        const size = () => (WIDTH - 0.5) / (globalThis.devicePixelRatio || 1);
        const plot = Object.create(this.plot, { innerWidth: { value: size }, innerHeight: { value: size } });
        return query.call(Object.create(this, { plot: { value: plot } }), filter);
      };
      Object.assign(client, { query: steady });
    }
    super.connect(client);
  }
}

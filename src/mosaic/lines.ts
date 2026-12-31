// Mosaic thins the points of long lines and areas in SQL, by the width of the plot and the pixels of the screen. The SQL
// then differs from screen to screen, and an answer recorded on one is not found on another. Thin them for one width instead.
import { ConnectedMark } from "@uwdata/mosaic-plot";

/** The width, in pixels, that lines are thinned for: at least as wide as a plot across the page */
const WIDTH = 1200;

type Query = (this: ConnectedMark, filter?: unknown[]) => unknown;

const { query } = ConnectedMark.prototype as unknown as { query: Query };

/** Make the SQL of lines and areas the same on every screen. Calling it again changes nothing. */
export const steadyLines = (): void => {
  const steady: Query = function (filter) {
    // Mosaic multiplies the size by the pixel ratio and rounds it up.
    const size = () => (WIDTH - 0.5) / (globalThis.devicePixelRatio || 1);
    const plot = Object.create(this.plot, { innerWidth: { value: size }, innerHeight: { value: size } });
    return query.call(Object.create(this, { plot: { value: plot } }), filter);
  };
  Object.assign(ConnectedMark.prototype, { query: steady });
};

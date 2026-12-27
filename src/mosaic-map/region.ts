// A region drawn on a map as an SQL condition. It knows nothing of the map or of what draws on it.

/** A column's name in SQL */
export const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** A closed ring of [longitude, latitude], as in GeoJSON. The first point can be repeated at the end. */
export type Ring = readonly (readonly [number, number])[];

type Edge = readonly [readonly [number, number], readonly [number, number]];

/** The sides a line drawn to the east can cross. A level side is never crossed. */
const edgesOf = (ring: Ring): Edge[] => ring.map((p, i): Edge => [p, ring[(i + 1) % ring.length]]).filter(([a, b]) => a[1] !== b[1]);

/** Joined in halves: a chain of hundreds would nest too deep for the parser. */
const sumOf = (terms: readonly string[]): string =>
  terms.length <= 2 ? terms.join(" + ") : `(${sumOf(terms.slice(0, terms.length >> 1))}) + (${sumOf(terms.slice(terms.length >> 1))})`;

/**
 * The SQL condition of the rows inside a ring. A point is inside when a line from it to the east crosses the ring an
 * odd number of times. It needs no extension of DuckDB, and the bounds let whole row groups be skipped.
 */
export const insideSql = ([latCol, lngCol]: readonly [string, string], ring: Ring): string => {
  const edges = edgesOf(ring);
  if (edges.length < 2) return "false";
  const [lat, lng] = [quote(latCol), quote(lngCol)];
  const [xs, ys] = [ring.map(([x]) => x), ring.map(([, y]) => y)];
  const crossed = edges.map(([a, b]) => {
    const [[x1, y1], [x2, y2]] = a[1] < b[1] ? [a, b] : [b, a];
    return `CASE WHEN ${lat} >= ${y1} AND ${lat} < ${y2} AND ${lng} < ${x1} + (${lat} - ${y1}) * ${(x2 - x1) / (y2 - y1)} THEN 1 ELSE 0 END`;
  });
  return `${lat} BETWEEN ${Math.min(...ys)} AND ${Math.max(...ys)} AND ${lng} BETWEEN ${Math.min(...xs)} AND ${Math.max(...xs)} AND (${sumOf(crossed)}) % 2 = 1`;
};

/** Whether a point is inside a ring, by the same rule as the SQL */
export const isInside = (ring: Ring, longitude: number, latitude: number): boolean =>
  edgesOf(ring).filter(([a, b]) => {
    const [[x1, y1], [x2, y2]] = a[1] < b[1] ? [a, b] : [b, a];
    return latitude >= y1 && latitude < y2 && longitude < x1 + (latitude - y1) * ((x2 - x1) / (y2 - y1));
  }).length % 2 === 1;

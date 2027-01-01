import type { AsyncDuckDB, AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import { stripLiterals } from "./sql.js";

// The spatial extension is large, so it is loaded only for SQL that needs it, and on the error
// DuckDB gives for a missing spatial function.

/** Whether the SQL calls an ST_* function outside string literals and comments. */
export const needsSpatial = (sql: string): boolean => /\bST_\w+\s*\(/i.test(stripLiterals(sql));

/** Whether the error comes from the spatial extension not being loaded. */
export const isSpatialMissing = (message: string): boolean =>
  /exists in the spatial extension/i.test(message) || /\b(function|type) with name (st_\w+|geometry)\b.*does not exist/i.test(message);

const spatial = new WeakMap<AsyncDuckDB, Promise<void>>();
const spatialLoaded = new WeakSet<AsyncDuckDB>();

// DuckDB 2.0 refuses ST_Distance_Sphere, the ST_*_Spheroid functions and ST_Transform until the axis
// order is set. false keeps the order of DuckDB 1.x, (latitude, longitude), so SQL written for it
// gives the same distances. GLOBAL, because each query may run on its own connection.
const LOAD_SPATIAL = "INSTALL spatial; LOAD spatial; SET GLOBAL geometry_always_xy = false";

export const loadSpatial = (db: AsyncDuckDB): Promise<void> => {
  const found = spatial.get(db);
  if (found) return found;
  const p = db
    .connect()
    .then((conn) => conn.query(LOAD_SPATIAL).finally(() => conn.close()))
    .then(() => {
      spatialLoaded.add(db);
    })
    .catch((e: unknown) => {
      spatial.delete(db);
      throw e;
    });
  spatial.set(db, p);
  return p;
};

/** Run fn, loading spatial first when the SQL needs it, and once more after a missing-spatial error. */
export const withSpatial = async <T>(db: AsyncDuckDB, sql: string, fn: () => Promise<T>): Promise<T> => {
  if (needsSpatial(sql)) await loadSpatial(db);
  // Once spatial is loaded, running the SQL again gives the same error.
  const loaded = spatialLoaded.has(db);
  try {
    return await fn();
  } catch (e) {
    if (loaded || !isSpatialMissing(String(e))) throw e;
    await loadSpatial(db);
    return fn();
  }
};

const SCHEMA = /^[a-z_][a-z0-9_]*$/;

/** Create the schema of the in-memory database if missing and make it the connection's default. */
export const useSchemaSql = (schema: string): string => {
  if (!SCHEMA.test(schema)) throw new Error(`"${schema}" cannot be used as a schema name`);
  return `CREATE SCHEMA IF NOT EXISTS memory.${schema}; USE memory.${schema}`;
};

/**
 * The result as Arrow IPC bytes, straight from DuckDB. AsyncDuckDBConnection.query would decode them into a table
 * that has to be encoded again.
 */
export const arrowIpc = (conn: AsyncDuckDBConnection, sql: string): Promise<Uint8Array> =>
  conn.useUnsafe((bindings, id) => bindings.runQuery(id, sql));

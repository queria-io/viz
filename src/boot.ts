import type { AsyncDuckDB, DuckDBBundles } from "@duckdb/duckdb-wasm";
import { createPrefetch, extensionPatch } from "./extensions.js";
import { stripLiterals } from "./sql.js";
import { assertWasmAllowed, fetchFrom, loadFailureHint } from "./fetch.js";

/**
 * Source put before the DuckDB worker script. It adds a Bearer token to the worker's XHRs, and only to
 * URLs under the datasets it was given (a dataset's metadata can name files of another one). DuckDB WASM sends no headers of its own (neither CREATE SECRET nor
 * EXTRA_HTTP_HEADERS reach the request in the browser), and keeping the token in a JS variable of the
 * worker keeps it out of reach of SQL. It takes only { queriaAuth: { token, roots } } messages and
 * does not pass them on to DuckDB.
 */
export const authPatch = `(() => {
  let token = null;
  let roots = [];
  self.addEventListener("message", (event) => {
    const auth = event.data && typeof event.data === "object" ? event.data.queriaAuth : undefined;
    if (auth === undefined) return;
    event.stopImmediatePropagation();
    token = auth && typeof auth.token === "string" ? auth.token : null;
    roots = auth && Array.isArray(auth.roots) ? auth.roots.map(String) : [];
  });
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    open.call(this, method, url, ...rest);
    // URL resolves "..", also when it is percent-encoded
    if (token !== null && URL.canParse(url) && roots.some((r) => new URL(url).href.startsWith(r))) {
      this.setRequestHeader("Authorization", "Bearer " + token);
    }
  };
})();
`;

export const bundlesAt = (base: string): DuckDBBundles => ({
  base: { mainModule: `${base}/duckdb-base.wasm`, mainWorker: `${base}/duckdb-browser-base.worker.js` },
});

const workers = new WeakMap<AsyncDuckDB, Worker>();
const authRoots = new WeakMap<AsyncDuckDB, Set<string>>();

/**
 * Send the token to URLs under these roots from now on, as well as to the roots given before: queries run
 * concurrently, and one that is still reading must keep its roots. A null token sends none.
 */
export const setAuth = (db: AsyncDuckDB, token: string | null, roots: readonly string[]): void => {
  const all = token === null ? new Set<string>() : new Set([...(authRoots.get(db) ?? []), ...roots]);
  authRoots.set(db, all);
  workers.get(db)?.postMessage({ queriaAuth: { token, roots: [...all] } });
};

const instantiate = async (bundles: DuckDBBundles): Promise<AsyncDuckDB> => {
  const duckdb = await import("@duckdb/duckdb-wasm");
  const bundle = await duckdb.selectBundle(bundles);
  if (!bundle.mainWorker) throw new Error("The DuckDB bundle has no worker script");
  // The worker lives on another origin, and a page with a strict-dynamic CSP blocks importScripts,
  // so fetch the script and start it from a blob URL.
  const res = await fetchFrom(bundle.mainWorker);
  if (!res.ok) throw new Error(`${bundle.mainWorker}: ${res.status}`);
  const url = URL.createObjectURL(new Blob([authPatch, extensionPatch, await res.text()], { type: "text/javascript" }));
  try {
    // A CSP without blob: in worker-src throws here, so this is inside the try that revokes the URL.
    const worker = new Worker(url);
    const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
    try {
      // Pages without cross-origin isolation cannot start threads.
      await (bundle.pthreadWorker
        ? db.instantiate(bundle.mainModule, bundle.pthreadWorker).catch(() => db.instantiate(bundle.mainModule))
        : db.instantiate(bundle.mainModule));
    } catch (e) {
      await db.terminate().catch(() => undefined);
      throw e;
    }
    workers.set(db, worker);
    return db;
  } finally {
    URL.revokeObjectURL(url);
  }
};

const fromJsDelivr = async (): Promise<AsyncDuckDB> => {
  const { getJsDelivrBundles } = await import("@duckdb/duckdb-wasm");
  return instantiate(getJsDelivrBundles());
};

/** Start DuckDB from jsDelivr, or from the given WASM URL first when there is one. */
export const boot = async (wasm?: string): Promise<AsyncDuckDB> => {
  assertWasmAllowed();
  const db = await (wasm === undefined
    ? fromJsDelivr()
    : instantiate(bundlesAt(wasm)).catch((e: unknown) =>
        fromJsDelivr().catch((e2: unknown) => {
          // The first error is about the copy the page asked for, which is what it allows in its Content Security Policy.
          throw new AggregateError([e, e2], `DuckDB WASM could not be started: ${e instanceof Error ? e.message : String(e)}`);
        }),
      ));
  try {
    // Read Parquet by range instead of downloading whole files. Arrow returns DECIMAL as an unscaled
    // integer, so let DuckDB convert it to DOUBLE.
    await db.open({ path: ":memory:", filesystem: { forceFullHTTPReads: false }, query: { castDecimalToDouble: true } });
  } catch (e) {
    await db.terminate().catch(() => undefined);
    const hint = loadFailureHint(String(e));
    throw hint ? new Error(hint, { cause: e }) : e;
  }
  return db;
};

const prefetchers = new WeakMap<AsyncDuckDB, ReturnType<typeof createPrefetch>>();
const extensions = new WeakMap<AsyncDuckDB, Map<string, Promise<void>>>();

/** Share concurrent loads on one worker. Retry failed downloads on the next query. */
export const loadCatalog = (db: AsyncDuckDB, extension: "ducklake" | "iceberg"): Promise<void> => {
  const loaded = extensions.get(db) ?? new Map<string, Promise<void>>();
  extensions.set(db, loaded);
  const found = loaded.get(extension);
  if (found) return found;
  const worker = workers.get(db);
  if (worker && !prefetchers.has(db)) prefetchers.set(db, createPrefetch(db, worker));
  const ready = prefetchers.get(db)?.(extension) ?? Promise.resolve();
  const pending = ready.then(() => db.connect()).then(async (conn) => {
    try {
      await conn.query(`INSTALL ${extension}; LOAD ${extension}`);
    } finally {
      await conn.close();
    }
  }).catch((err: unknown) => {
    loaded.delete(extension);
    const hint = loadFailureHint(String(err));
    throw hint ? new Error(hint, { cause: err }) : err;
  });
  loaded.set(extension, pending);
  return pending;
};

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

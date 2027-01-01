import type { AsyncDuckDB, DuckDBBundles } from "@duckdb/duckdb-wasm";
import { assertWasmAllowed, fetchFrom, loadFailureHint } from "./fetch.js";

export const bundlesAt = (base: string): DuckDBBundles => ({
  base: { mainModule: `${base}/duckdb-base.wasm`, mainWorker: `${base}/duckdb-browser-base.worker.js` },
});

type WorkerSetup = {
  prelude: string;
  ready(db: AsyncDuckDB, worker: Worker): void;
};

const instantiate = async (bundles: DuckDBBundles, setup: WorkerSetup): Promise<AsyncDuckDB> => {
  const duckdb = await import("@duckdb/duckdb-wasm");
  const bundle = await duckdb.selectBundle(bundles);
  if (!bundle.mainWorker) throw new Error("The DuckDB bundle has no worker script");
  // The worker lives on another origin, and a page with a strict-dynamic CSP blocks importScripts,
  // so fetch the script and start it from a blob URL.
  const res = await fetchFrom(bundle.mainWorker);
  if (!res.ok) throw new Error(`${bundle.mainWorker}: ${res.status}`);
  const url = URL.createObjectURL(new Blob([setup.prelude, await res.text()], { type: "text/javascript" }));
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
    setup.ready(db, worker);
    return db;
  } finally {
    URL.revokeObjectURL(url);
  }
};

const fromJsDelivr = async (setup: WorkerSetup): Promise<AsyncDuckDB> => {
  const { getJsDelivrBundles } = await import("@duckdb/duckdb-wasm");
  return instantiate(getJsDelivrBundles(), setup);
};

/** Start DuckDB from jsDelivr, or from the given WASM URL first when there is one. */
export const boot = async (wasm: string | undefined, setup: WorkerSetup): Promise<AsyncDuckDB> => {
  assertWasmAllowed();
  const db = await (wasm === undefined
    ? fromJsDelivr(setup)
    : instantiate(bundlesAt(wasm), setup).catch((e: unknown) =>
        fromJsDelivr(setup).catch((e2: unknown) => {
          // The first error is about the copy the page asked for, which is what it allows in its Content Security Policy.
          throw new AggregateError([e, e2], `DuckDB WASM could not be started: ${e instanceof Error ? e.message : String(e)}`);
        }),
      ));
  try {
    // Keep DECIMAL in IPC for recorded tables. Flechette applies its scale when reading rows.
    await db.open({ path: ":memory:", filesystem: { forceFullHTTPReads: false }, query: { castDecimalToDouble: false } });
    const conn = await db.connect();
    await conn.query("INSTALL ducklake; LOAD ducklake").finally(() => conn.close());
  } catch (e) {
    await db.terminate().catch(() => undefined);
    const hint = loadFailureHint(String(e));
    throw hint ? new Error(hint, { cause: e }) : e;
  }
  return db;
};

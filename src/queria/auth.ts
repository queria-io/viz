import type { AsyncDuckDB } from "@duckdb/duckdb-wasm";

/**
 * Source put before the DuckDB worker script. It adds a Bearer token to the worker's XHRs, and only to
 * the origins it was given. DuckDB WASM sends no headers of its own (neither CREATE SECRET nor
 * EXTRA_HTTP_HEADERS reach the request in the browser), and keeping the token in a JS variable of the
 * worker keeps it out of reach of SQL. It takes only { queriaAuth: { token, origins } } messages and
 * does not pass them on to DuckDB.
 */
export const authPatch = `(() => {
  let token = null;
  let origins = [];
  self.addEventListener("message", (event) => {
    const auth = event.data && typeof event.data === "object" ? event.data.queriaAuth : undefined;
    if (auth === undefined) return;
    event.stopImmediatePropagation();
    token = auth && typeof auth.token === "string" ? auth.token : null;
    origins = auth && Array.isArray(auth.origins) ? auth.origins.map((o) => String(o) + "/") : [];
  });
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    open.call(this, method, url, ...rest);
    if (token !== null && origins.some((o) => String(url).startsWith(o))) {
      this.setRequestHeader("Authorization", "Bearer " + token);
    }
  };
})();
`;

const workers = new WeakMap<AsyncDuckDB, Worker>();
const authOrigins = new WeakMap<AsyncDuckDB, Set<string>>();

/**
 * Send the token to these origins from now on, as well as to the origins given before: queries run
 * concurrently, and one that is still reading must keep its origins. A null token sends none.
 */
export const setAuth = (db: AsyncDuckDB, token: string | null, origins: readonly string[]): void => {
  const all = token === null ? new Set<string>() : new Set([...(authOrigins.get(db) ?? []), ...origins]);
  authOrigins.set(db, all);
  workers.get(db)?.postMessage({ queriaAuth: { token, origins: [...all] } });
};

export const workerAuth = {
  prelude: authPatch,
  ready(db: AsyncDuckDB, worker: Worker) {
    workers.set(db, worker);
  },
};

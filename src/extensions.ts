import type { AsyncDuckDB } from "@duckdb/duckdb-wasm";

const dependencies = {
  ducklake: ["ducklake", "parquet", "httpfs"],
  iceberg: ["iceberg", "parquet", "httpfs", "avro"],
};

async function repository(db: AsyncDuckDB) {
  const conn = await db.connect();
  try {
    const row = (await conn.query("SELECT version() AS version, platform FROM pragma_platform()")).get(0);
    if (row?.platform === "wasm_eh" && /^v\d+\.\d+\.\d+$/.test(row.version)) {
      return `https://extensions.duckdb.org/${row.version}/${row.platform}/`;
    }
  } finally {
    await conn.close();
  }
}

// DuckDB's synchronous XHRs serialize extension downloads. Stage each file once per worker,
// including dependencies shared by concurrent DuckLake and Iceberg loads.
export function createPrefetch(db: AsyncDuckDB, worker: Worker) {
  const base = repository(db).catch(() => undefined);
  const downloads = new Map<string, Promise<void>>();
  async function stage(url: string) {
    try {
      const res = await fetch(url, { credentials: "omit", redirect: "error", signal: AbortSignal.timeout(4000) });
      if (res.status !== 200) return;
      const blob = await res.blob();
      if (await blob.slice(0, 4).text() !== "\0asm") return;
      worker.postMessage({ queriaExtension: { url, blob } });
    } catch {
      // INSTALL still runs and supplies the original error if the native request also fails.
    }
  }
  return async (catalog: keyof typeof dependencies) => {
    const prefix = await base;
    if (!prefix) return;
    await Promise.all(dependencies[catalog].map((name) => {
      const url = prefix + name + ".duckdb_extension.wasm";
      const pending = downloads.get(url) ?? stage(url);
      downloads.set(url, pending);
      return pending;
    }));
  };
}

// Only redirect a matching synchronous GET once. DuckDB still installs and verifies the file.
export const extensionPatch = `(() => {
  const files = new Map();
  self.addEventListener("message", (event) => {
    const file = event.data?.queriaExtension;
    if (!file) return;
    event.stopImmediatePropagation();
    files.set(file.url, file.blob);
    const url = file.url;
    setTimeout(() => files.delete(url), 30000);
  });
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    if (method !== "GET" || rest[0] !== false || !files.has(url)) {
      return open.call(this, method, url, ...rest);
    }
    const local = URL.createObjectURL(files.get(url));
    files.delete(url);
    const send = this.send;
    this.send = function(...args) {
      delete this.send;
      const type = this.responseType;
      try {
        return send.apply(this, args);
      } catch {
        // A page's connect-src may exclude blob URLs.
        open.call(this, method, url, ...rest);
        this.responseType = type;
        return send.apply(this, args);
      } finally {
        URL.revokeObjectURL(local);
      }
    };
    return open.call(this, method, local, ...rest);
  };
})();
`;

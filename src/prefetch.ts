// Keep the npm pin beside the version and platform reported by its bundled engine.
export const duckdbWasmVersion = "1.33.1-dev114.0";
export const duckdbVersion = "v2.0.0";
export const platform = "wasm_eh";

const extensions = {
  ducklake: ["ducklake", "parquet", "httpfs"],
  iceberg: ["iceberg", "avro", "parquet", "httpfs"],
};

async function warm(name: string) {
  try {
    const url = `https://extensions.duckdb.org/${duckdbVersion}/${platform}/${name}.duckdb_extension.wasm`;
    const response = await fetch(url, { credentials: "omit" });
    if (response.ok) await response.arrayBuffer();
  } catch {
    // Cache warming is optional. DuckDB's normal INSTALL/LOAD handles errors.
  }
}

/** Share hints across connections. Never delay LOAD or send the bytes to the worker. */
export function extensionPrefetcher() {
  const started = new Set<string>();
  return (catalog: keyof typeof extensions) => {
    for (const name of extensions[catalog]) {
      if (started.has(name)) continue;
      started.add(name);
      void warm(name);
    }
  };
}

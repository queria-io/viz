import { httpStore, open, tableFiles, readRows, openParquet, type Version } from "fdl-v2";
import type { Dataset } from "./client.js";
import { icebergType } from "./fdl/schema.js";
import { sqlConnection, type Options, type Materialized, type SqlConnection } from "./fdl/connection.js";
import type { Rows } from "./fdl/types.js";

export { sqlConnection, type SqlConnection, type Materialized, type Options };

export type Input = {
  alias: string;
  handle?: string;
  dataset: string;
  version: string;
  commit?: string;
  table: string;
  columns?: string[];
  /** Maximum number of live rows loaded, before running any chart SQL. */
  limit?: number;
  /** Attribution for the source, including any required licenses. */
  attribution?: Pick<Dataset, "title" | "page_url" | "licenses">;
};

type Field = { name: string; type: string; required: boolean };
export type FdlOptions = Options & {
  onLoad?: (alias: string, rows: Rows, fields: Field[]) => void;
  materialized?: Materialized;
};

/** Resolve each exact public release once and materialize only the requested columns. */
export async function fdlConnection(inputs: readonly Input[], options: FdlOptions = {}): Promise<SqlConnection> {
  const { signal, materialized } = options;
  signal?.throwIfAborted();
  const releases = new Map<string, string>();
  const names = new Set(Object.keys(materialized?.tables ?? {}).map((k) => k.toLowerCase()));
  for (const { alias, handle = "queria", dataset, version, table, limit } of inputs) {
    if (
      ![alias, handle, dataset].every((x) => typeof x === "string" && /^[\w-]+$/.test(x)) ||
      alias in Object.prototype ||
      names.has(alias.toLowerCase()) ||
      !/^[\w-]+\.[\w-]+$/.test(table) ||
      !/^\d+\.\d+\.\d+$/.test(version)
    )
      throw Error("Invalid or duplicate FDL table reference");
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw Error("Invalid row limit");
    // Recorded documents index versions by dataset name.
    const name = handle + "/" + dataset;
    if (releases.has(name) && releases.get(name) !== version) throw Error("Conflicting versions for " + name);
    releases.set(name, version);
    names.add(alias.toLowerCase());
  }

  const versions = new Map<string, Promise<Version>>();
  const loaded = await Promise.all(
    inputs.map(async (input) => {
      const { alias, handle = "queria", dataset, version, table, limit = Infinity } = input;
      const name = handle + "/" + dataset;
      const root = "https://data.queria.io/datasets/" + name + "/";
      const store = httpStore(root, { fetch: (url, init) => fetch(url, { ...init, signal }) });
      const key = name + "@" + version;
      if (!versions.has(key)) versions.set(key, open(store, version));
      const release = await versions.get(key)!;
      if (input.commit !== undefined && release.commit !== input.commit) throw Error("Unexpected commit for " + key);
      const files = tableFiles(release, table);
      if (!files) throw Error("Missing table " + table);
      const resource = release.manifest.resources.find(
        (r) => r["fdl:files"] && (r.name.includes(".") ? r.name : "main." + r.name) === table,
      );
      const fields = (resource?.schema?.fields ?? []).map((f) => ({
        name: f.name ?? "",
        type: f["fdl:type"],
        required:
          f.constraints != null &&
          typeof f.constraints === "object" &&
          "required" in f.constraints &&
          f.constraints.required === true,
      }));
      const columns = input.columns ?? fields.map((f) => f.name);
      if (!columns.length || new Set(columns).size !== columns.length) throw Error("Invalid projection for " + table);
      const types = Object.fromEntries(
        columns.map((k) => {
          const field = fields.find((f) => f.name === k);
          if (!k || !field || k === "__proto__") throw Error("Invalid column " + k);
          return [k, icebergType(field.type)];
        }),
      );
      const rows: Rows = [];
      for (const file of files) {
        if (rows.length >= limit) break;
        signal?.throwIfAborted();
        const parquet = await openParquet(store, file);
        // A row range addresses physical rows. Account for deleted positions before slicing.
        const rowEnd = Math.min(file.rows, limit - rows.length + (file.deletes?.rows ?? 0));
        for (const row of await readRows(parquet, { columns, rowStart: 0, rowEnd })) {
          if (rows.length >= limit) break;
          for (const k of columns) {
            const v = row[k];
            if (typeof v === "bigint") {
              if (!Number.isSafeInteger(Number(v))) throw RangeError("Unsafe integer in " + k);
              row[k] = Number(v);
            }
          }
          rows.push(row);
        }
      }
      signal?.throwIfAborted();
      options.onLoad?.(alias, rows, fields);
      const source: Dataset = {
        ...input.attribution,
        qualified_name: name,
        catalog_url: root + "rest/" + encodeURIComponent(release.commit) + "/?v=" + version,
      };
      return { alias, data: { rows, columns, types }, source };
    }),
  );
  return sqlConnection(
    {
      tables: { ...materialized?.tables, ...Object.fromEntries(loaded.map((t) => [t.alias, t.data])) },
      sources: [
        ...(materialized?.sources ?? []),
        ...new Map(loaded.map((t) => [t.source.catalog_url, t.source])).values(),
      ],
    },
    options,
  );
}

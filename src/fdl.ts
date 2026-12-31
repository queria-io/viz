import { connect, type Fetch } from "@queria-io/fdl";
import type { Dataset, Connection } from "./client.js";
import { icebergType } from "./fdl/schema.js";
import { sqlConnection } from "./sql/connection.js";

export type Input = {
  alias: string;
  /** Fully qualified name, e.g. "queria/lg_code". */
  dataset: string;
  version: string;
  commit?: string;
  table: string;
  columns?: string[];
  /** Reject the connection if this input exceeds the bound. No partial tables. */
  maxRows?: number;
  attribution?: Pick<Dataset, "title" | "page_url" | "licenses">;
};
export type FdlOptions = { signal?: AbortSignal };
export type SqlConnection = Pick<Connection, "arrow" | "sources"> & { dispose(): void };

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
type Schema = { "schema-id": number; fields: { name: string; type: unknown }[] };

// FDL 0.36 exposes names but no types on SqlResult. Reuse the Iceberg REST
// response from its fetch hook, including for empty and all-null columns.
async function openDataset(input: Input, signal?: AbortSignal) {
  const schemas = new Map<string, Schema>();
  const request: Fetch = async (url, init) => {
    const response = await fetch(url, { ...init, signal: signal ?? init?.signal });
    const table = /\/namespaces\/([\w-]+)\/tables\/([\w-]+)$/.exec(url);
    if (table && response.ok) {
      const { metadata } = await response.clone().json();
      const schema = metadata?.schemas?.find((s: Schema) => s["schema-id"] === metadata["current-schema-id"]);
      if (schema) schemas.set(table[1] + "." + table[2], schema);
    }
    return response;
  };
  const db = await connect("https://data.queria.io/datasets/" + input.dataset + "/", {
    version: input.version,
    fetch: request,
  });
  return { db, schemas };
}

/** Resolve each exact public release once and read each projection with FDL SQL. */
export async function fdlConnection(inputs: readonly Input[], { signal }: FdlOptions = {}): Promise<SqlConnection> {
  signal?.throwIfAborted();
  const releases = new Map<string, string>();
  const names = new Set<string>();
  for (const input of inputs) {
    const { alias, dataset, version, table, columns, maxRows } = input;
    if (
      typeof alias !== "string" ||
      !/^[\w-]+$/.test(alias) ||
      alias in Object.prototype ||
      names.has(alias.toLowerCase()) ||
      typeof dataset !== "string" ||
      !/^[\w-]+\/[\w-]+$/.test(dataset) ||
      !/^[\w-]+\.[\w-]+$/.test(table) ||
      !/^\d+\.\d+\.\d+$/.test(version) ||
      "handle" in input ||
      "limit" in input
    )
      throw Error("Invalid or duplicate FDL table reference");
    if (
      columns !== undefined &&
      (!Array.isArray(columns) ||
        !columns.length ||
        columns.some((k) => typeof k !== "string" || !k || k === "__proto__") ||
        new Set(columns).size !== columns.length)
    )
      throw Error("Invalid projection for " + table);
    if (maxRows !== undefined && (!Number.isSafeInteger(maxRows) || maxRows < 0 || maxRows >= Number.MAX_SAFE_INTEGER))
      throw Error("Invalid maxRows");
    if (releases.has(dataset) && releases.get(dataset) !== version) throw Error("Conflicting versions for " + dataset);
    releases.set(dataset, version);
    names.add(alias.toLowerCase());
  }

  const datasets = new Map<string, ReturnType<typeof openDataset>>();
  const loaded = await Promise.all(
    inputs.map(async (input) => {
      const { alias, dataset, table, columns, maxRows } = input;
      if (!datasets.has(dataset)) datasets.set(dataset, openDataset(input, signal));
      const { db, schemas } = await datasets.get(dataset)!;
      if (input.commit !== undefined && db.commit !== input.commit) throw Error("Unexpected commit for " + dataset);
      const projection = columns?.map(quote).join(", ") ?? "*";
      const bound = maxRows === undefined ? "" : " LIMIT " + (maxRows + 1);
      const result = await db.query("SELECT " + projection + " FROM " + quote(table) + bound, { signal });
      const rows = await result.toArray();
      signal?.throwIfAborted();
      if (maxRows !== undefined && rows.length > maxRows)
        throw RangeError(table + " exceeds maxRows (" + maxRows + ")");
      const schema = schemas.get(table);
      if (!schema) throw Error("Missing Iceberg schema for " + table);
      const types = Object.fromEntries(
        result.columns.map((k) => {
          const field = schema.fields.find((f) => f.name === k);
          if (typeof field?.type !== "string" || k === "__proto__") throw Error("Unsupported column " + k);
          return [k, icebergType(field.type)];
        }),
      );
      for (const row of rows) {
        for (const k of result.columns) {
          const value = row[k];
          if (typeof value === "bigint") {
            if (!Number.isSafeInteger(Number(value))) throw RangeError("Unsafe integer in " + k);
            row[k] = Number(value);
          }
        }
      }
      const source: Dataset = {
        ...input.attribution,
        qualified_name: dataset,
        catalog_url: db.catalogUrl,
        versioned_catalog_url: db.catalogUrl,
      };
      return { alias, data: { rows, columns: [...result.columns], types }, source };
    }),
  );
  return sqlConnection(
    {
      tables: Object.fromEntries(loaded.map((t) => [t.alias, t.data])),
      sources: [...new Map(loaded.map((t) => [t.source.qualified_name, t.source])).values()],
    },
    { signal },
  );
}

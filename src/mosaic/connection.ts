import type { Connector } from "@uwdata/mosaic-core";
import type { Connection } from "../client.js";

/**
 * A Mosaic Connector that runs SQL in the connection's DuckDB. Datasets the SQL names are attached on first use.
 * `schema` keeps the tables Mosaic creates (sources and pre-aggregates) in a schema of their own.
 */
export const queriaConnector = (q: Pick<Connection, "arrow">, { schema }: { schema?: string } = {}): Connector =>
  ({
    query: async ({ type, sql }: { type: string; sql: string }) => {
      const bytes = await q.arrow(sql, { schema });
      return type === "exec" ? undefined : bytes;
    },
  }) as Connector;

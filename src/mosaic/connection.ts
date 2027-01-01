import type { Connector } from "@uwdata/mosaic-core";
import type { ArrowConnection } from "../connection.js";

/**
 * A Mosaic Connector that runs SQL through the supplied Arrow connection.
 * `schema` keeps the tables Mosaic creates (sources and pre-aggregates) in a schema of their own.
 */
export const arrowConnector = (q: ArrowConnection, { schema }: { schema?: string } = {}): Connector =>
  ({
    query: async ({ type, sql }: { type: string; sql: string }) => {
      const bytes = await q.arrow(sql, { schema });
      return type === "exec" ? undefined : bytes;
    },
  }) as Connector;

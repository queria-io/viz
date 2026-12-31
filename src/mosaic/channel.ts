// Aggregate expressions and parameter bindings shared by maps, KPIs and inline values.
import { isParam, isSelection, type Param, type Selection } from "@uwdata/mosaic-core";
import { avg, column, count, first, last, max, median, min, mode, stddev, sum, variance, verbatim, type ExprNode } from "@uwdata/mosaic-sql";
import { sqlValue } from "../sql.js";

const AGGREGATES: Record<string, (c: string) => ExprNode> = { avg, sum, min, max, median, mode, first, last, stddev, variance };

/** The SQL of a channel: a column, or an aggregate. Params named in {"sql": ...} are written in as literals. */
export const channel = (v: string | Record<string, string | null> | undefined, params: (sql: string) => string): { expr: ExprNode; aggregate: boolean } | null => {
  if (v === undefined || v === null) return null;
  if (typeof v === "string") return { expr: column(v), aggregate: false };
  const [[fn, arg]] = Object.entries(v);
  if (fn === "sql" && typeof arg === "string") return { expr: verbatim(params(arg)), aggregate: true };
  if (fn === "count") return { expr: typeof arg === "string" ? count(arg) : count(), aggregate: true };
  const agg = AGGREGATES[fn];
  if (!agg || typeof arg !== "string") throw new Error(`Cannot read the channel ${JSON.stringify(v)}`);
  return { expr: agg(arg), aggregate: true };
};

const PARAM = /\$([A-Za-z_][A-Za-z0-9_]*)/g;

/**
 * The SQL with the Params it names ("$name") written in as literals. The first time a Param is written, a change of
 * its value calls `changed`, so the client queries again.
 */
export const writeParams = (
  sql: string,
  params: ReadonlyMap<string, Param<unknown> | Selection>,
  watched: Set<Param<unknown>>,
  changed: () => void,
): string =>
  sql.replace(PARAM, (all, name: string) => {
    const p = params.get(name);
    if (!p || !isParam(p) || isSelection(p)) return all;
    if (!watched.has(p)) {
      watched.add(p);
      p.addEventListener("value", changed);
    }
    return sqlValue(p.value);
  });

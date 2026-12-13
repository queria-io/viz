// Data computed in JavaScript: {"type": "compute", "fn": "isochrone", "args": {"latitude": "$latitude", ...}}. The function is
// called with the values of its args, and its rows become a table that specs read like any other data. When a Param
// in the args changes, the function runs again, and the data whose SQL reads the table are made again.
import { isParam, type Param, type Selection } from "@uwdata/mosaic-core";
import { lit } from "../sql.js";

/** A result table, as Mosaic's coordinator returns it */
export type ComputeTable = { numRows: number; getChild(name: string): { toArray(): ArrayLike<unknown> } | null; toArray(): object[] };

/** A function a document can compute data with. `columns` names each column and its DuckDB type. */
export type ComputeFn = {
  columns: Readonly<Record<string, string>>;
  run: (args: Record<string, unknown>, ctx: { query: (sql: string) => Promise<ComputeTable> }) => Promise<readonly Record<string, unknown>[]>;
};

export type ComputeData = { type: "compute"; fn: string; args?: Record<string, unknown> };

export const isCompute = (d: unknown): d is ComputeData => typeof d === "object" && d !== null && (d as { type?: unknown }).type === "compute";

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

const sqlValue = (v: unknown): string =>
  v === null || v === undefined
    ? "NULL"
    : typeof v === "number"
      ? Number.isFinite(v) ? String(v) : "NULL"
      : typeof v === "bigint"
        ? String(v)
        : typeof v === "boolean"
          ? String(v).toUpperCase()
          : v instanceof Date
            ? Number.isNaN(v.getTime()) ? "NULL" : lit(v.toISOString())
            : typeof v === "object"
              ? lit(JSON.stringify(v))
              : lit(String(v));

/** Rows per INSERT */
const CHUNK = 5000;

/** The statements that replace the table with the rows: CREATE OR REPLACE, then INSERTs of CHUNK rows. */
export const tableStatements = (name: string, columns: Readonly<Record<string, string>>, rows: readonly Record<string, unknown>[]): string[] => {
  const names = Object.keys(columns);
  const create = `CREATE OR REPLACE TABLE ${quote(name)} (${names.map((c) => `${quote(c)} ${columns[c]}`).join(", ")})`;
  const inserts = Array.from({ length: Math.ceil(rows.length / CHUNK) }, (_, i) => rows.slice(i * CHUNK, (i + 1) * CHUNK)).map(
    (chunk) => `INSERT INTO ${quote(name)} VALUES ${chunk.map((r) => `(${names.map((c) => sqlValue(r[c])).join(", ")})`).join(", ")}`,
  );
  return [create, ...inserts];
};

/** The names of the Params an args object refers to with "$name" */
export const argParams = (args: Record<string, unknown> = {}): string[] =>
  Object.values(args).flatMap((v) => (typeof v === "string" && v.startsWith("$") ? [v.slice(1)] : []));

/** The value of each arg: the Param's value for "$name", the value itself otherwise. */
export const argValues = (args: Record<string, unknown> = {}, value: (name: string) => unknown): Record<string, unknown> =>
  Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "string" && v.startsWith("$") ? value(v.slice(1)) : v]));

/** The first value of each Param the doc declares, before Mosaic makes the Params */
export const declaredValue = (params: Readonly<Record<string, unknown>>, name: string): unknown => {
  const p = params[name];
  return typeof p === "object" && p !== null && !Array.isArray(p) ? (p as { value?: unknown }).value : p;
};

export const paramValue = (p: Param<unknown> | Selection | undefined): unknown => (p && isParam(p) ? p.value : undefined);

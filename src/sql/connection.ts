import type { ColumnTable } from "../runtime-columns.js";
import type { ViewerSelections } from "../runtime-selection.js";
import type { Connection, Dataset } from "../client.js";
import type { Tables, Rows, Types } from "./types.js";
import { typed, schemaOf } from "./schema.js";
import { decimalNumber, decimalType } from "./numeric.js";
import { encode } from "./arrow-types.js";
import { describeQuery, runSQL, statements } from "./dialect.js";

export type Materialized = {
  tables: Record<string, { rows: Rows; columns: string[]; types: Types }>;
  sources?: Dataset[];
};
type Options = { selections?: ViewerSelections; signal?: AbortSignal; castDecimalToDouble?: boolean };
export type SqlConnection = Pick<Connection, "arrow" | "sources"> & {
  load(name: string, table: Materialized["tables"][string] | ColumnTable, schema: string): void;
  releaseSchema(schema: string): Promise<void>;
  dispose(): void;
};

function memory(rows: Rows, columns: string[], types: Types): Tables[string] {
  if (rows.length) {
    const decimals = columns.filter((k) => decimalType(types[k]));
    if (!decimals.length) return typed(rows, types);
    return typed(
      rows.map((row) => {
        const copy = { ...row };
        for (const k of decimals) if (row[k] != null) copy[k] = decimalNumber(row[k], types[k]);
        return copy;
      }),
      types,
    );
  }
  return {
    columns,
    types,
    numRows: 0,
    scan: () => ({ appliedWhere: false, appliedLimitOffset: false, async *rows() {} }),
  };
}
function describe(sql: string, tables: Tables, schema: string) {
  const q = sql.slice(5).replace(/\s+GROUP BY ALL\s*$/i, "");
  const pairs = describeQuery(/^SELECT /i.test(q) ? q : "SELECT * FROM " + q, tables, schema);
  if (!pairs.length || pairs.some(([k, t]) => !k || !t)) throw Error("Unknown schema for " + sql);
  const columns = ["column_name", "column_type", "null", "key", "default", "extra"];
  return encode(
    pairs.map(([column_name, column_type]) => ({
      column_name,
      column_type,
      null: "YES",
      key: null,
      default: null,
      extra: null,
    })),
    columns,
    Object.fromEntries(columns.map((k) => [k, "VARCHAR"])),
  );
}

/** A document schema owns its derived tables. The projected input tables are shared read-only. */
export function sqlConnection({ tables: inputs, sources = [] }: Materialized, { signal, selections, castDecimalToDouble = true }: Options = {}): SqlConnection {
  const raw: Tables = Object.create(null),
    scopes = new Map<string, Tables>();
  const quote = (id: string) => '"' + id.replaceAll('"', '""') + '"';
  for (const [alias, { rows, columns, types }] of Object.entries(inputs)) {
    if (alias in Object.prototype) throw Error("Reserved name");
    raw[alias] = memory(rows, columns, types);
  }
  const aggregates = new WeakMap<Tables[string], string>();
  let closed = false;
  function scope(schema: string) {
    if (closed) throw Error("Connection disposed");
    signal?.throwIfAborted();
    if (!scopes.has(schema)) scopes.set(schema, { ...raw });
    return scopes.get(schema)!;
  }
  const invalidate = (tables: Tables) => {
    for (const k of Object.keys(tables)) if (aggregates.has(tables[k])) delete tables[k];
  };
  const arrow: SqlConnection["arrow"] = async (sql, { schema = "default" } = {}) => {
    const tables = scope(schema);
    const run = async (query: string) => {
      const result = await runSQL(query, tables, schema, signal);
      if (result instanceof Uint8Array) throw Error("Unexpected IPC in table creation");
      return result;
    };
    if (/^DESC /i.test(sql)) return describe(sql, tables, schema);
    const pre = sql.match(
      /^CREATE SCHEMA IF NOT EXISTS "(q_\w+)";\s*CREATE TABLE IF NOT EXISTS "\1"\."(preagg_\w+)" AS (SELECT [\s\S]*)$/,
    );
    if (!pre) {
      const batch = statements(sql);
      if (batch.length > 1) {
        if (!batch.every((s) => /^CREATE (OR REPLACE )?(TEMP )?TABLE /i.test(s)))
          throw Error("Only table creation batches are supported");
        const saved = { ...tables };
        try {
          for (const part of batch) await arrow(part, { schema });
        } catch (e) {
          scopes.set(schema, saved);
          throw e;
        }
        return new Uint8Array();
      }
      sql = batch[0] ?? "";
    }
    const typed = sql.match(/^CREATE OR REPLACE TABLE "([\w]+)" \((.*)\)$/i);
    if (typed) {
      const key = typed[1];
      if (Object.hasOwn(raw, key) || key in Object.prototype) throw Error("Reserved name");
      const cols = typed[2].split(/,\s*/).map((x) => {
        const m = x.match(/^"([^"]+)"\s+(DOUBLE|FLOAT|INTEGER|BIGINT|VARCHAR|BOOLEAN)$/i);
        if (!m) throw Error("Unsupported compute column " + x);
        return [m[1], m[2].toUpperCase()];
      });
      invalidate(tables);
      tables[key] = memory(
        [],
        cols.map((c) => c[0]),
        Object.fromEntries(cols),
      );
      return new Uint8Array();
    }
    const insert = sql.match(/^INSERT INTO "(\w+)" VALUES ([\s\S]+)$/i);
    if (insert) {
      const key = insert[1],
        before = tables[key];
      if (!Object.hasOwn(tables, key) || Object.hasOwn(raw, key)) throw Error("Invalid INSERT target");
      const cols = Array.isArray(before) ? Object.keys(before[0]) : before.columns;
      const rows = (await run("SELECT * FROM (VALUES " + insert[2] + ") AS v(" + cols.map(quote).join(",") + ")")).rows;
      const existing = Array.isArray(before) ? before : selections?.columns.get(before)?.materialize() ?? [];
      tables[key] = memory([...existing, ...rows], cols, schemaOf(before));
      invalidate(tables);
      return new Uint8Array();
    }
    const create = sql.match(
      /^CREATE (?:OR REPLACE )?(?:TEMP )?TABLE (?:IF NOT EXISTS )?"?(\w+)"? AS ((?:SELECT|WITH)\s[\s\S]*)/i,
    );
    if (pre || create) {
      if (pre && pre[1] !== schema) throw Error("Unexpected schema");
      const name = pre ? pre[2] : create![1];
      if (Object.hasOwn(raw, name) || name in Object.prototype) throw Error("Reserved name");
      if (!pre) invalidate(tables);
      if (pre && Object.hasOwn(tables, name) && !aggregates.has(tables[name])) throw Error("Reserved aggregate name");
      const reused = Boolean(pre && aggregates.get(tables[name]) === pre[3]);
      if (!reused) {
        const result = await run(pre ? pre[3] : create![2]);
        tables[name] = memory(result.rows, result.columns, result.types);
        if (pre) aggregates.set(tables[name], pre[3]);
      }
      return new Uint8Array();
    }
    if (!/^\s*(SELECT|WITH)\s/i.test(sql)) throw Error("Unsupported SQL: " + sql.slice(0, 55));
    const result = await runSQL(sql, tables, schema, signal, selections);
    if (result instanceof Uint8Array) return result;
    return encode(result.rows, result.columns, result.types, { castDecimalToDouble });
  };
  return {
    arrow,
    load(name, table, schema) {
      if (!/^\w+$/.test(name) || name in Object.prototype || Object.hasOwn(raw, name)) throw Error("Invalid table name");
      if (!schema) throw Error("Missing schema");
      const tables = scope(schema);
      const value = "vectors" in table ? table : memory(table.rows, table.columns, table.types);
      invalidate(tables);
      if ("vectors" in table) selections?.columns.set(table, table);
      else if (Array.isArray(value)) selections?.register(value);
      tables[name] = value;
    },
    async sources() {
      return structuredClone(sources);
    },
    async releaseSchema(schema) {
      scopes.delete(schema);
    },
    dispose() {
      closed = true;
      scopes.clear();
      for (const name of Object.keys(raw)) delete raw[name];
    },
  };
}

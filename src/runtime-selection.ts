import { countColumns, projectColumns, type ColumnTable } from "./runtime-columns.js";
import type { ExprNode, Statement } from "squirreling";
import { schemaOf } from "./sql/schema.js";
import type { Rows, Tables } from "./sql/types.js";

type Counts = { key: string; rows: [number, unknown][] };
type Result = { rows: Rows; columns: string[]; types: Record<string, string> };
type Plan = { result: Result | Uint8Array } | { remember: (rows: Rows) => void };

function identifier(expr?: ExprNode) {
  return expr?.type === "identifier" && expr.prefix === undefined ? expr.name : undefined;
}

function selection(expr: ExprNode | undefined, key: string) {
  if (expr?.type !== "in valuelist" || identifier(expr.expr) !== key || !expr.values.length) return;
  const values = new Set<number>();
  for (const item of expr.values) {
    if (item.type !== "literal" || typeof item.value !== "number" || !Number.isSafeInteger(item.value)) return;
    values.add(item.value);
  }
  return values;
}

// Only IPC inputs registered at load time are immutable. Replacing a table creates
// a new array, even in another schema. Keep at most one small histogram per array.
export class ViewerSelections {
  readonly columns = new WeakMap<Tables[string], ColumnTable>();
  private readonly inputs = new WeakMap<Rows, Counts | undefined>();

  register(rows: Rows) {
    this.inputs.set(rows, undefined);
  }

  plan(ast: Statement, tables: Tables): Plan | undefined {
    if (ast.type !== "select" || ast.positional || ast.distinct || ast.from?.type !== "table" ||
        ast.joins.length || ast.having || ast.limit !== undefined || ast.offset !== undefined) return;
    const rows = tables[ast.from.table];
    const numeric = this.columns.get(rows);
    if (!numeric && (!Array.isArray(rows) || !this.inputs.has(rows))) return;
    const types = schemaOf(rows);
    const key = identifier(ast.groupBy[0] ?? (ast.where?.type === "in valuelist" ? ast.where.expr : undefined));
    if (key ? types[key] !== "INTEGER" : !numeric || ast.where || ast.groupBy.length) return;

    if (!ast.groupBy.length) {
      if (ast.orderBy.length) return;
      const values = key ? selection(ast.where, key) : undefined;
      if (ast.where && !values) return;
      const columns: string[] = [];
      for (const c of ast.columns) {
        if (c.type !== "derived" || c.alias !== undefined) return;
        const name = identifier(c.expr);
        if (!name || !["INTEGER", "DOUBLE"].includes(types[name]) || columns.includes(name)) return;
        columns.push(name);
      }
      if (numeric) return { result: projectColumns(numeric, columns, key, values) };
      if (!Array.isArray(rows) || !values || !key) return;
      // Only the IPC encoder consumes these rows. It reads just the projected
      // columns, so keep the original row references and the source order.
      return { result: { columns, types, rows: rows.filter(row => values.has(row[key] as number)) } };
    }

    // Mosaic adds a boolean to the existing ordered counts on a toggle.
    // Any change to the input set, grouping or sort must use the SQL engine.
    const [first, count, flag] = ast.columns;
    const [order] = ast.orderBy;
    if (!key || ast.where || ast.groupBy.length !== 1 || ast.orderBy.length !== 1 ||
        order.columnIndex !== undefined || identifier(order.expr) !== key || order.direction !== "ASC" || order.nulls !== "LAST" ||
        first?.type !== "derived" || first.alias !== undefined || identifier(first.expr) !== key ||
        count?.type !== "derived" || !count.alias || count.alias === key || count.alias in Object.prototype ||
        count.expr.type !== "function" || count.expr.funcName !== "count" || count.expr.distinct || count.expr.filter ||
        count.expr.args.length !== 1 || identifier(count.expr.args[0]) !== key) return;
    const measure = count.alias;
    if (numeric) {
      const marker = flag?.type === "derived" ? flag.alias : undefined;
      const values = flag?.type === "derived" ? selection(flag.expr, key) : undefined;
      if (ast.columns.length !== 2 && (ast.columns.length !== 3 || !marker || !values ||
          marker === key || marker === measure || marker in Object.prototype)) return;
      const result = countColumns(numeric, key, measure, marker, values);
      return result && { result };
    }
    if (!Array.isArray(rows)) return;
    if (ast.columns.length === 2) {
      return { remember: result => {
        if (result.length > 4096 || result.some(row => typeof row[key] !== "number")) return;
        this.inputs.set(rows, { key, rows: result.map(row => [row[key] as number, row[measure]]) });
      } };
    }
    if (ast.columns.length !== 3 || flag.type !== "derived" || !flag.alias ||
        flag.alias === key || flag.alias === measure || flag.alias in Object.prototype) return;
    const marker = flag.alias;
    const values = selection(flag.expr, key);
    const cached = this.inputs.get(rows);
    if (!values || cached?.key !== key) return;
    return { result: {
      columns: [key, measure, marker],
      types: { [key]: types[key], [measure]: "BIGINT", [marker]: "BOOLEAN" },
      rows: cached.rows.map(([value, n]) => ({ [key]: value, [measure]: n, [marker]: values.has(value) })),
    } };
  }
}

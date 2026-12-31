import { decimalNumber, decimalType, numericExpression } from "./numeric.js";
import type { ExprNode, Statement } from "squirreling";
import type { EmptyTable, Rows, Tables, Types } from "./types.js";

// Keep metadata off the row objects, including when the result contains only nulls.
const schemas = new WeakMap<Rows, Types>();
export function typed(rows: Rows, types: Types): Rows {
  // A caller can share a materialized array between connections with different schemas.
  const table = schemas.has(rows) && schemas.get(rows) !== types ? rows.slice() : rows;
  schemas.set(table, types);
  return table;
}

export function schemaOf(table?: Rows | EmptyTable): Types {
  return (Array.isArray(table) ? schemas.get(table) : table?.types) ?? {};
}

const primitives = new Map(Object.entries({
  string: "VARCHAR", int: "INTEGER", long: "BIGINT", boolean: "BOOLEAN", float: "FLOAT",
  double: "DOUBLE", date: "DATE", timestamp: "TIMESTAMP", timestamptz: "TIMESTAMPTZ",
}));

export function icebergType(type: string): string {
  const decimal = /^decimal\((\d+),\s*(\d+)\)$/i.exec(type);
  if (decimal) {
    const p = Number(decimal[1]), s = Number(decimal[2]);
    if (p >= 1 && p <= 38 && s <= p) return `DECIMAL(${p},${s})`;
  }
  const sql = primitives.get(type);
  if (!sql) throw new TypeError("Unsupported Iceberg type: " + type);
  return sql;
}

type Hint = string | undefined;
type Projection = [Hint, Hint][];
const decimal = (precision: number, scale: number) =>
  precision > 38 ? "DOUBLE" : `DECIMAL(${precision},${scale})`;

export function literal(value: unknown, text = ""): Hint {
  switch (typeof value) {
    case "string": return "VARCHAR";
    case "boolean": return "BOOLEAN";
    case "bigint": return "BIGINT";
    case "number": {
      const fixed = /^-?(\d*)\.(\d*)$/.exec(text);
      if (fixed) {
        const width = fixed[1].length + fixed[2].length;
        if (width > 38) throw RangeError("Unsupported DECIMAL literal");
        return decimal(width, fixed[2].length);
      }
      if (/e/i.test(text) || !Number.isInteger(value)) return "DOUBLE";
      return value >= -2147483648 && value <= 2147483647 ? "INTEGER" : "BIGINT";
    }
  }
}

function dimensions(type: string): [number, number] {
  const fixed = /^DECIMAL\((\d+),(\d+)\)$/.exec(type);
  if (fixed) return [Number(fixed[1]), Number(fixed[2])];
  return [type === "INTEGER" ? 10 : type === "BIGINT" ? 19 : type === "HUGEINT" ? 38 : 0, 0];
}

export function common(a: Hint, b: Hint, op?: string): Hint {
  if (!a || !b) return a ?? b;
  if (!op && a === b) return a;
  for (const t of ["VARCHAR", "DOUBLE", "FLOAT"]) if (a === t || b === t) return t;
  if (a.startsWith("DECIMAL") || b.startsWith("DECIMAL")) {
    const [p, s] = dimensions(a), [q, r] = dimensions(b);
    if (op === "*") return decimal(p + q, s + r);
    const scale = Math.max(s, r);
    return decimal(Math.max(p - s, q - r) + scale + Number(op === "+" || op === "-"), scale);
  }
  return [a, b].includes("HUGEINT") ? "HUGEINT" : [a, b].includes("BIGINT") ? "BIGINT" : a;
}

function functionType(e: Extract<ExprNode, { type: "function" | "window" }>, args: Hint[]): Hint {
  const fn = e.funcName.toLowerCase(), a = args[0];
  if (["count", "row_number", "rank", "dense_rank", "length"].includes(fn)) return "BIGINT";
  if (["avg", "median", "stddev", "sqrt", "pow", "percent_rank", "floor", "ceil", "ceiling"].includes(fn)) return "DOUBLE";
  if (["printf", "chr", "concat", "string_agg", "upper", "lower", "substr"].includes(fn)) return "VARCHAR";
  if (fn === "starts_with") return "BOOLEAN";
  if (args[1] === "DATE" && e.args[0]?.type === "literal" && /^(year|month|day)$/i.test(String(e.args[0].value))) {
    if (fn === "date_trunc") return "TIMESTAMP";
    if (fn === "extract") return "BIGINT";
  }
  if (fn === "if") return common(args[1], args[2]);
  if (fn === "coalesce") return args.reduce<Hint>((x, y) => common(x, y), undefined);
  if (fn === "sum") {
    if (a?.startsWith("DECIMAL")) return decimal(38, dimensions(a)[1]);
    return a && /INT|BOOLEAN/.test(a) ? "HUGEINT" : "DOUBLE";
  }
  if (fn === "round" && a?.startsWith("DECIMAL")) {
    const [p, s] = dimensions(a);
    const digits = e.args[1]?.type === "literal" ? Math.max(0, Number(e.args[1].value)) : 0;
    return digits >= s ? a : decimal(p - s + 1 + digits, digits);
  }
  if (["round", "lag", "lead", "abs", "max", "min", "nullif", "first", "last"].includes(fn)) return a;
}

// Propagate SQL types through the parsed query before executing it. In particular,
// values alone cannot distinguish INTEGER from BIGINT or a null from a typed null.
export function project(ast: Statement, { tables, query }: { tables: Tables; query: string }, execute = false): Projection {
  type Fields = Map<string, Hint>;
  const fieldsOf = (cols: Projection): Fields => {
    const fields: Fields = new Map();
    for (const [name, type] of cols) if (name) fields.set(name, type);
    return fields;
  };

  function select(node: Statement, env: Map<string, Fields>): Projection {
    if (node.type === "with") {
      const local = new Map(env);
      for (const c of node.ctes) local.set(c.name, fieldsOf(select(c.query, local)));
      return select(node.query, local);
    }
    if (node.type === "compound") {
      const right = select(node.right, env);
      return select(node.left, env).map(([k, t], i) => [k, common(t, right[i]?.[1])]);
    }
    if (node.type === "show tables") return [["name", "VARCHAR"]];

    const fields: Fields = new Map();
    const sources = new Map<string, Fields>();
    function source(alias: string | undefined, name: string, subquery?: Statement) {
      const types = subquery ? fieldsOf(select(subquery, env)) : env.get(name) ?? new Map(Object.entries(schemaOf(tables[name])));
      sources.set(alias ?? name, types);
      for (const [k, t] of types) fields.set(k, t);
    }
    const from = node.from;
    if (from?.type === "subquery") source(from.alias, "", from.query);
    if (from?.type === "table") source(from.alias, from.table);
    for (const join of node.joins) source(join.alias, join.table, join.subquery?.query);

    // Type-check each expression before lowering it to the corresponding scalar
    // function. A sum used directly by division is converted to DOUBLE in DuckDB.
    const grouped = node.groupBy.length > 0;
    function expr(e?: ExprNode): Hint { return infer(e, false); }
    function infer(e: ExprNode | undefined, floating: boolean): Hint {
      if (!e) return;
      function lower(types: Hint[]) {
        if (!execute || !e) return;
        const replacement = numericExpression(e, types, floating, grouped);
        if (replacement) {
          for (const key of Object.keys(e)) Reflect.deleteProperty(e, key);
          Object.assign(e, replacement);
        }
      }
      switch (e.type) {
        case "subquery": return select(e.subquery, env)[0]?.[1];
        case "identifier": return e.prefix ? sources.get(e.prefix)?.get(e.name) : fields.get(e.name);
        case "literal": {
          const text = query.slice(e.positionStart, e.positionEnd);
          const type = literal(e.value, text);
          if (execute && typeof e.value === "number") {
            if (type && decimalType(type)) decimalNumber(text, type);
            else if (/^-?\d+$/.test(text) && !Number.isSafeInteger(e.value)) throw RangeError("Unsafe integer literal");
          }
          return type;
        }
        case "cast": {
          const type = e.toType.toUpperCase();
          lower([expr(e.expr)]);
          if (type === "INT") return "INTEGER";
          if (type === "REAL") return "FLOAT";
          if (type === "BOOL") return "BOOLEAN";
          return type === "STRING" || type === "TEXT" ? "VARCHAR" : type;
        }
        case "case":
          expr(e.caseExpr);
          e.whenClauses.forEach(c => expr(c.condition));
          return e.whenClauses.reduce<Hint>((t, c) => common(t, expr(c.result)), expr(e.elseResult));
        case "unary": {
          const type = expr(e.argument);
          return e.op === "-" ? type : "BOOLEAN";
        }
        case "binary": {
          const left = infer(e.left, e.op === "/"), right = infer(e.right, e.op === "/");
          if (e.op === "||") {
            lower([left, right]);
            return "VARCHAR";
          }
          if (e.op === "/") return "DOUBLE";
          const { op } = e;
          lower([left, right]);
          return ["+", "-", "*", "%"].includes(op) ? common(left, right, op) : "BOOLEAN";
        }
        case "function":
        case "window": {
          if (e.type === "function") expr(e.filter);
          else {
            e.orderBy.forEach(o => expr(o.expr));
            e.partitionBy.forEach(expr);
          }
          const args = e.args.map(expr);
          const type = functionType(e, args);
          lower(args);
          return type;
        }
        case "in": expr(e.expr); select(e.subquery, env); return "BOOLEAN";
        case "in valuelist": expr(e.expr); e.values.forEach(expr); return "BOOLEAN";
        case "exists":
        case "not exists": select(e.subquery, env); return "BOOLEAN";
      }
    }

    const result: Projection = [];
    for (const col of node.columns) {
      if (col.type === "star") {
        for (const [key, types] of sources) if (!col.table || col.table === key) result.push(...types);
      } else {
        const type = expr(col.expr);
        result.push([col.alias ?? (col.expr.type === "identifier" ? col.expr.name : undefined), type]);
        if (col.alias && !fields.has(col.alias)) fields.set(col.alias, type);
      }
    }
    expr(node.where);
    expr(node.having);
    node.joins.forEach(j => expr(j.on));
    node.groupBy.forEach(expr);
    node.orderBy.forEach(o => expr(o.expr));
    return result;
  }
  return select(ast, new Map());
}

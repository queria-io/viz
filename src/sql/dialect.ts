import type { ViewerSelections } from "../runtime-selection.js";
import { numericFunctions, decimalNumber, decimalType } from "./numeric.js";
import { typed, literal, common, project } from "./schema.js";
import { parseSql, tokenizeSql, executeSql, collect } from "squirreling";
import type {
  ExecuteSqlOptions,
  ExprNode,
  SelectStatement,
  SqlPrimitive,
  Token,
  UserDefinedFunction,
} from "squirreling";
import type { Tables } from "./types.js";

type Edit = [start: number, end: number, text: string];

// Protect SQL literals, comments and quoted identifiers from dialect rewrites.
const quoted = /'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\//g;

// Mosaic bins a continuous brush with (floor((scale)::DOUBLE * ...))::INTEGER.
// Match the operand on the masked SQL so nested casts and quoted parentheses
// do not change the boundaries of the outer expression.
function expressionCasts(sql: string) {
  if (!sql.includes("::")) return sql;
  const opens: number[] = [];
  const edits: Edit[] = [];
  const tokens = /(?:\b\w+)?\(|\)(?:\s*::\s*(DOUBLE|INT|VARCHAR|BIGINT|FLOAT|INTEGER)\b)?/gi;
  for (const match of sql.matchAll(tokens)) {
    if (match[0].endsWith("(")) {
      opens.push(match.index);
    } else {
      const start = opens.pop();
      if (start !== undefined && match[1]) {
        edits.push([start, start, "CAST("], [match.index + 1, match.index + match[0].length, " AS " + match[1] + ")"]);
      }
    }
  }
  return applyEdits(sql, edits);
}

function applyEdits(sql: string, edits: Edit[]) {
  for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0]))
    sql = sql.slice(0, start) + text + sql.slice(end);
  return sql;
}

function casts(query: string) {
  const fragments: string[] = [];
  if (/@\d+@/.test(query.replace(quoted, ""))) throw Error("Unsupported token");
  const masked = query.replace(quoted, (s) => {
    fragments.push(s);
    return "@" + (fragments.length - 1) + "@";
  });
  const cast = expressionCasts(
    masked.replace(/(row_number\(\)\s+over\s*\([^()]+\))::int\b/gi, "CAST($1 AS INT)"),
  )
    .replace(/[\p{L}_$][\p{L}\p{N}_$]*/gu, (name) => (/[^\x00-\x7F]/.test(name) ? '"' + name + '"' : name))
    .replace(
      /(?<![\w$.])((?:@\d+@|"[^"]+"|[\w$]+)(?:\.(?:@\d+@|"[^"]+"|[\w$]+))*)\s*::\s*(DOUBLE|INT|VARCHAR|BIGINT|FLOAT|INTEGER)\b/gi,
      (_, x, t) => "CAST(" + x + " AS " + t + ")",
    );
  return cast.replace(/@(\d+)@/g, (_, i) => fragments[i]);
}

function printf(pattern: SqlPrimitive, ...args: SqlPrimitive[]) {
  if (pattern == null || args.some((x) => x == null)) return null;
  if (typeof pattern !== "string") throw Error("printf expects a format string");
  let i = 0;
  const text = pattern.replace(
    /%%|%([+,]{0,2})(0?)(\d*)(?:\.(\d+))?([dfgs])|%/g,
    (token, flag, zero, width, precision, type) => {
      if (token === "%%") return "%";
      if (!type || i >= args.length || Number(width) > 256 || Number(precision) > 20)
        throw Error("Unsupported printf format: " + token);
      const v = args[i++];
      if (type === "s") return String(v);
      const n = Number(v);
      if (!Number.isFinite(n) || (type === "d" && !Number.isSafeInteger(n))) throw Error("Unsupported printf value");
      if (type === "g") throw Error("Unsupported printf format %g");
      const abs = Math.abs(n);
      const result = type === "d" ? String(abs) : abs.toFixed(precision === undefined ? 6 : +precision);
      const digits = flag.includes(",")
        ? result.replace(/^\d+/, (x) => x.replace(/\B(?=(\d{3})+(?!\d))/g, ","))
        : result;
      const sign = n < 0 ? "-" : flag.includes("+") ? "+" : "";
      return zero ? sign + digits.padStart(+width - sign.length, "0") : (sign + digits).padStart(+width);
    },
  );
  if (i !== args.length) throw Error("Unexpected printf arguments");
  return text;
}

// Positive filter only. A JSON array preserves tuple boundaries (including embedded delimiters).
function tupleFilters(t: Token[], edits: Edit[]) {
  for (let i = 1; i < t.length; i++) {
    if (t[i].type !== "paren" || t[i].value !== "(") continue;
    let prev = i - 1;
    while (t[prev]?.value === "(") prev--;
    if (!["WHERE", "AND", "OR"].some((w) => isWord(t[prev], w))) continue;
    function columns(start: number) {
      let j = start;
      while (t[j]?.type === "identifier") {
        if (t[++j]?.type !== "comma") return j;
        j++;
      }
    }
    const end = columns(i + 1);
    if (
      !end ||
      end - i < 4 ||
      t[end].value !== ")" ||
      !isWord(t[end + 1], "IN") ||
      t[end + 2]?.value !== "(" ||
      !isWord(t[end + 3], "SELECT")
    )
      continue;
    const right = end + 4,
      stop = columns(right);
    if (!stop || stop - right !== end - i - 1 || !isWord(t[stop], "FROM")) continue;
    const pos = t[i].positionStart;
    edits.push(
      [pos, pos, "__viz_tuple"],
      [t[right].positionStart, t[right].positionStart, "__viz_tuple("],
      [t[stop - 1].positionEnd, t[stop - 1].positionEnd, ")"],
    );
  }
}

const functions: Record<string, UserDefinedFunction> = {
  ...numericFunctions,
  __viz_tuple: {
    arguments: { min: 2, max: 32 },
    apply: (...parts) => {
      if (parts.some((x) => x == null)) return null;
      return JSON.stringify(parts, (_, value) => {
        if (typeof value !== "bigint") return value;
        if (!Number.isSafeInteger(Number(value))) throw Error("Unsafe integer in composite key");
        return Number(value);
      });
    },
  },
  if: { arguments: { min: 3, max: 3 }, apply: (cond, a, b) => (cond ? a : b) },
  starts_with: {
    arguments: { min: 2, max: 2 },
    apply: (x, y) => (x == null || y == null ? null : String(x).startsWith(String(y))),
  },
  printf: { arguments: { min: 1 }, apply: printf },
};

// Quoted identifiers occupy more source characters than their unquoted value.
function isWord(t: Token | undefined, v: string): boolean {
  return (
    !!t &&
    (t.type === "keyword" || t.type === "identifier") &&
    t.positionEnd - t.positionStart === t.value.length &&
    t.value.toUpperCase() === v
  );
}

// Squirreling accepts in-memory tables in place of inline VALUES. Keep the
// synthetic tables local to this one statement, including for DESCRIBE.
function translate(sql: string, base: Tables, schema: string) {
  const tables = { ...base };
  const original = casts(sql);
  const t = tokenizeSql(original);
  const edits: Edit[] = [];
  for (let i = 0; i < t.length; i++) {
    if (isWord(t[i], "FILTER") && t[i + 1]?.value === "(" && !isWord(t[i + 2], "WHERE")) {
      edits.push([t[i + 1].positionEnd, t[i + 1].positionEnd, "WHERE "]);
    }
    if (isWord(t[i], "BOOL_OR") && t[i + 1]?.value === "(") edits.push([t[i].positionStart, t[i].positionEnd, "MAX"]);
    if (
      t[i].value === schema &&
      t[i].type === "identifier" &&
      t[i + 1]?.value === "." &&
      /^preagg_\w+$/.test(t[i + 2]?.value)
    ) {
      edits.push([t[i].positionStart, t[i + 2].positionStart, ""]);
    }
    if (t[i].type !== "paren" || t[i].value !== "(" || !isWord(t[i + 1], "VALUES")) continue;
    let j = i + 2;
    function take(s: string) {
      if (t[j]?.type === (s === "," ? "comma" : "paren") && t[j]?.value === s) {
        j++;
        return true;
      }
      return false;
    }
    function expect(s: string) {
      if (!take(s)) throw Error("Expected " + s + " in VALUES");
    }
    const rows: SqlPrimitive[][] = [],
      types: (string | undefined)[] = [];
    do {
      expect("(");
      const row: SqlPrimitive[] = [];
      do {
        const v = t[j++];
        const index = row.length;
        if (v.type === "string") row.push(v.value);
        else if (v.type === "number") {
          const n = Number(v.value);
          if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER) throw Error("Unsafe numeric literal");
          const type = literal(n, v.value);
          row.push(type && decimalType(type) ? decimalNumber(v.value, type) : n);
        } else if (isWord(v, "NULL")) row.push(null);
        else if (isWord(v, "TRUE") || isWord(v, "FALSE")) row.push(isWord(v, "TRUE"));
        else throw Error("VALUES supports scalar literals only");
        types[index] = common(types[index], literal(row[index], v.value));
      } while (take(","));
      expect(")");
      rows.push(row);
    } while (take(","));
    expect(")");
    if (isWord(t[j], "AS")) j++;
    const alias = t[j++];
    if (!alias || !["identifier", "keyword"].includes(alias.type)) throw Error("VALUES requires an alias");
    expect("(");
    const names: string[] = [];
    do {
      const name = t[j++];
      if (!name || !["identifier", "keyword"].includes(name.type)) throw Error("Invalid VALUES column");
      names.push(name.originalValue ?? name.value);
    } while (take(","));
    expect(")");
    if (new Set(names).size !== names.length || rows.some((r) => r.length !== names.length))
      throw Error("Invalid VALUES columns");
    const table = "__viz_values_" + i;
    if (Object.hasOwn(tables, table)) throw Error("Internal name collision");
    tables[table] = rows.map((r) => Object.fromEntries(names.map((k, i) => [k, r[i]])));
    typed(tables[table], Object.fromEntries(names.map((k, i) => [k, types[i] ?? "INTEGER"])));
    edits.push([
      t[i].positionStart,
      t[j - 1].positionEnd,
      table + " AS " + original.slice(alias.positionStart, alias.positionEnd),
    ]);
    i = j - 1;
  }
  tupleFilters(t, edits);
  return { query: orderedPartition(applyEdits(original, edits)), tables };
}

export function describeQuery(sql: string, tables: Tables, schema: string) {
  const options = translate(sql, tables, schema);
  return project(parseSql({ query: options.query, functions }), options);
}

export async function runSQL(sql: string, tables: Tables, schema: string, signal?: AbortSignal, selections?: ViewerSelections) {
  const options = translate(sql, tables, schema);
  // DuckDB can reference an earlier projection alias in a window sort key.
  const ast = parseSql({ query: options.query, functions });
  function windowAliases(node: unknown) {
    if (!node || typeof node !== "object") return;
    if ("orderBy" in node && Array.isArray(node.orderBy)) for (const item of node.orderBy) item.nulls ??= "LAST";
    if ("type" in node && node.type === "select") {
      const aliases = new Map<string, ExprNode>();
      for (const column of (node as SelectStatement).columns) {
        if (column.type === "star") continue;
        if (column.expr?.type === "window") {
          for (const order of column.expr.orderBy ?? []) {
            const ref = order.expr;
            if (ref.type === "identifier" && !ref.prefix) {
              const expr = aliases.get(ref.name);
              if (expr) order.expr = structuredClone(expr);
            }
          }
        }
        if (column.alias && column.expr?.type !== "window") aliases.set(column.alias, column.expr);
      }
    }
    for (const child of Object.values(node)) windowAliases(child);
  }
  const projected = project(ast, options, true);
  windowAliases(ast);
  const plan = selections?.plan(ast, options.tables);
  if (plan && "result" in plan) return plan.result;
  const r = executeSql({ tables: options.tables as ExecuteSqlOptions["tables"], query: ast, functions, signal });
  const rows = await collect(r);
  plan?.remember(rows);
  const generated = r.columns.filter(
    (c) =>
      /^__window_\d+$/.test(c) &&
      !sql.includes(c) &&
      !Object.values(tables).some((t) => (Array.isArray(t) ? Object.hasOwn(t[0] ?? {}, c) : t.columns.includes(c))),
  );
  for (const row of rows) for (const key of generated) delete row[key];
  const columns = r.columns.filter((k) => !generated.includes(k));
  const types = Object.fromEntries(
    columns.map((k, i) => [k, projected[i]?.[1] ?? literal(rows.find((r) => r[k] != null)?.[k]) ?? "DOUBLE"]),
  );
  return { rows, columns, types };
}

export function statements(sql: string) {
  const parts = [];
  let pos = 0;
  for (const m of sql.matchAll(new RegExp(quoted.source + "|;", "g"))) {
    if (m[0] === ";") {
      parts.push(sql.slice(pos, m.index));
      pos = m.index + 1;
    }
  }
  parts.push(sql.slice(pos));
  return parts.map((s) => s.trim()).filter(Boolean);
}

// Squirreling 0.17 has grouped string_agg but no aggregate windows. For a
// single unfiltered derived source, lower an ordered partition to a correlated
// scalar aggregate. Do not move an outer WHERE, JOIN, or grouping across it.
function orderedPartition(query: string) {
  if (!/string_agg\s*\(/i.test(query)) return query;
  const t = tokenizeSql(query);
  if (!isWord(t[0], "SELECT") || query.includes("__viz_partition")) return query;
  let depth = 0,
    from = -1;
  for (let i = 1; i < t.length; i++) {
    if (t[i].type === "paren") depth += t[i].value === "(" ? 1 : -1;
    if (!depth && isWord(t[i], "FROM")) {
      from = i;
      break;
    }
  }
  if (from < 0 || t[from + 1].value !== "(" || t.at(-2)?.value !== ")") return query;
  for (let i = from + 1; i < t.length - 2; i++) {
    if (t[i].type === "paren") depth += t[i].value === "(" ? 1 : -1;
    if (!depth) return query;
  }
  const tokens = t.slice(0, from);
  const i = tokens.findIndex((s) => isWord(s, "STRING_AGG"));
  if (i < 0) return query;
  const fragment = query.slice(t[i].positionStart, t[from].positionStart);
  const m = fragment.match(
    /^string_agg\(\s*(\w+)\s*,\s*('(?:''|[^'])*')\s+order by\s+(\w+)(\s+asc|\s+desc)?\s*\)\s+over\s*\(\s*partition by\s+(\w+)\s*\)/i,
  );
  if (!m) return query;
  const [, field, separator, sort, direction = "", part] = m;
  const agg = `(SELECT string_agg(${field},${separator})
    FROM (SELECT * FROM __viz_partition ORDER BY ${sort}${direction}) __part
    WHERE __part.${part}=__src.${part} OR (__part.${part} IS NULL AND __src.${part} IS NULL))`;
  const source = query.slice(t[from + 1].positionStart);
  const projection = query.slice(0, t[i].positionStart) + agg + fragment.slice(m[0].length);
  return `WITH __viz_partition AS ${source} ${projection} FROM __viz_partition __src`;
}

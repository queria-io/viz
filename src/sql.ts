/** Quote a string as an SQL literal. */
export const lit = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/**
 * Blank out string literals and comments, scanning left to right. A quoted identifier that is a plain name loses its
 * quotes, and any other ("a.b", "人口") becomes "_".
 */
export const stripLiterals = (sql: string): string =>
  sql.replace(/'(?:[^']|'')*'|"((?:[^"]|"")*)"|--[^\n]*|\/\*[\s\S]*?\*\//g, (m, quoted?: string) =>
    quoted !== undefined ? (/^[a-z_][a-z0-9_]*$/i.test(quoted) ? quoted : "_") : m.startsWith("'") ? "''" : " ",
  );

/**
 * Dataset names referenced in SQL. Tables are written as <dataset>.<schema>.<table>,
 * so the first part of every three-part name outside string literals and comments is a dataset.
 * A struct field read as alias.column.field also matches; the client skips names that are not datasets.
 */
export const datasetsIn = (sql: string): string[] => [
  ...new Set(
    [...stripLiterals(sql).matchAll(/\b([a-z_][a-z0-9_]*)\.[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*/gi)].map(
      (m) => m[1].toLowerCase(),
    ),
  ),
];

/** A JavaScript value written in SQL. A number or a date SQL cannot write (NaN, an invalid date) is NULL. */
export const sqlValue = (v: unknown): string =>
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

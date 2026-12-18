// A value in a sentence: the "value" input ({"input": "value", "from", "value", "filterBy", "unit"}), and the
// `:value[text]{from=... value=...}` directive that puts one in a text block. A column or aggregate reads the rows
// the selection lets through, as a KPI's, so it changes with the views.
import type { KpiOptions } from "./kpi.js";

/** The options of a value input, as a KPI's without the number compared with */
export type ValueOptions = Pick<KpiOptions, "from" | "value" | "filterBy" | "unit" | "compact"> & {
  /** Text shown until the value is there */
  placeholder?: string;
};

/** Plain text for a value input. Preserve strings (including codes with leading zeros) and format only numbers. */
export const formatValue = (value: unknown, { unit = "", compact = true }: Pick<ValueOptions, "unit" | "compact">, lang: string): string => {
  if (typeof value === "string") return value + unit;
  if (typeof value !== "bigint" && (typeof value !== "number" || !Number.isFinite(value))) return "–";
  const text = compact && (value >= 1e4 || value <= -1e4)
    ? new Intl.NumberFormat(lang, { notation: "compact", maximumSignificantDigits: 4 }).format(value)
    : value.toLocaleString(lang, { maximumFractionDigits: 2 });
  return text + unit;
};

/** The spec of a value input, with its Selection by name ("$name") */
export type ValueSpec = { input: "value"; filterBy?: string } & Omit<ValueOptions, "filterBy">;

/** A directive in a text block: the spec of its value input, or why it cannot be read. */
export type TextValue = { spec: ValueSpec; problem?: undefined } | { spec?: undefined; problem: string };

const DIRECTIVE = /:value(?:\[([^\]\n]*)\])?\{([^}\n]*)\}/g;
const ATTRIBUTE = /\s*([A-Za-z][\w-]*)=(?:"([^"]*)"|'([^']*)'|([^\s"'}]+))\s*/y;
const KEYS = new Set(["from", "value", "sql", "filterBy", "unit", "compact"]);
// Code is written as it is: a directive in it is text. A code span ends in its paragraph, as in Markdown: a lone
// backtick does not pair with one after a blank line.
const CODE = /(`{3,}|~{3,})[\s\S]*?\1|(`+)(?:[^`\n]|\n(?![ \t]*\n))*?\2/g;

const attributes = (text: string): Record<string, string> | string => {
  const found: Record<string, string> = {};
  ATTRIBUTE.lastIndex = 0;
  while (ATTRIBUTE.lastIndex < text.length) {
    const start = ATTRIBUTE.lastIndex;
    const m = ATTRIBUTE.exec(text);
    if (!m) return text.slice(start).trim() === "" ? found : `cannot read "${text.slice(start).trim()}"`;
    found[m[1]] = m[2] ?? m[3] ?? m[4];
  }
  return found;
};

const textValue = (label: string | undefined, attrs: string): TextValue => {
  const a = attributes(attrs);
  if (typeof a === "string") return { problem: a };
  const unknown = Object.keys(a).filter((k) => !KEYS.has(k));
  if (unknown.length > 0) return { problem: `${unknown.join(", ")}: not an option of :value (${[...KEYS].join(", ")})` };
  if (!a.from) return { problem: ":value needs from" };
  if ((a.value === undefined) === (a.sql === undefined)) return { problem: ":value needs one of value and sql" };
  if (a.compact !== undefined && a.compact !== "true" && a.compact !== "false") return { problem: "compact is true or false" };
  return {
    spec: {
      input: "value",
      from: a.from,
      value: a.sql !== undefined ? { sql: a.sql } : a.value,
      ...(a.filterBy && { filterBy: a.filterBy }),
      ...(a.unit && { unit: a.unit }),
      ...(a.compact === "false" && { compact: false }),
      ...(label && { placeholder: label }),
    },
  };
};

/**
 * The `:value[text]{...}` directives of a text block's Markdown, in the order they are written, code left out.
 * Options: from (a data), value (a column) or sql (an aggregate, such as "sum(population)", where "$name" is a
 * Param), filterBy ("$name" of a Selection), unit, compact. The text in brackets is shown until the value is there.
 */
export const textValues = (markdown: string): TextValue[] =>
  [...markdown.replace(CODE, (code) => " ".repeat(code.length)).matchAll(DIRECTIVE)].map((m) => textValue(m[1], m[2]));

/**
 * The text of a text block with its directives replaced: `slot(i, raw)` gives what the i-th directive (written as
 * `raw`) becomes. Code is left as it is.
 */
export const splitTextValues = <T>(markdown: string, slot: (i: number, raw: string) => T): (string | T)[] => {
  const blank = markdown.replace(CODE, (code) => " ".repeat(code.length));
  const parts: (string | T)[] = [];
  let at = 0;
  [...blank.matchAll(DIRECTIVE)].forEach((m, i) => {
    parts.push(markdown.slice(at, m.index), slot(i, m[0]));
    at = m.index + m[0].length;
  });
  return [...parts, markdown.slice(at)].filter((p) => p !== "");
};

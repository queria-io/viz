// One number of a data shown large, with its change from another number under it: Queria's KPI input
// ({"input": "kpi", "from", "filterBy", "value", "compare", ...}). The numbers are aggregates over the rows the
// selection lets through, so a selection in another view changes them.
import { MosaicClient, type Param, type Selection } from "@uwdata/mosaic-core";
import { first, Query, type ExprNode, type FilterExpr } from "@uwdata/mosaic-sql";
import { channel, writeParams } from "../mosaic-map/map.js";
import { esc } from "../render/escape.js";
import { formatValue, type ValueOptions } from "./value.js";

/** A column, or one aggregate such as {"sum": "population"} or {"sql": "sum(a) / sum(b)"} */
type Channel = string | Record<string, string | null>;

export type KpiOptions = {
  from: string;
  filterBy?: Selection;
  /** The number shown large. A column reads the first row, for a data of one row. */
  value: Channel;
  /** The number to compare with, as `value` */
  compare?: Channel;
  /** Text above the number, such as "人口". */
  label?: string;
  /** Text after the number, such as "人". With "%", the change is written in points (pt) instead of as a rate. */
  unit?: string;
  /** Text before the change. "前年比" on Japanese pages and "vs previous year" elsewhere by default. */
  compareLabel?: string;
  /** Write 10,000 and above as 万 and 億 (K, M and B elsewhere). True by default. */
  compact?: boolean;
};

const num = (v: unknown): number | undefined => {
  const n = typeof v === "bigint" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

/** A number for the reader: 万 and 億 on Japanese pages (K, M, B elsewhere) from 10,000 when compact, else in full. */
export const kpiNumber = (v: number, lang: string, compact = true): string =>
  formatValue(v, { compact }, lang);

/** The change as a rate with its sign, such as "+1.2%". Undefined when the number compared with is 0. */
export const changeRate = (current: number, previous: number): string | undefined =>
  previous === 0 ? undefined : `${current >= previous ? "+" : "−"}${((Math.abs(current - previous) / Math.abs(previous)) * 100).toFixed(1)}%`;

const signed = (d: number, lang: string, compact: boolean): string => `${d >= 0 ? "+" : "−"}${kpiNumber(Math.abs(d), lang, compact)}`;

/** The HTML of one number large, with its change from `previous` under it. The change is not colored, as a rise is not always good. */
export const kpiHtml = (current: number | undefined, previous: number | undefined, options: KpiOptions, lang: string): string => {
  const { label, unit = "", compact = true } = options;
  const head = label ? `<div style="font-size:13px;opacity:.7">${esc(label)}</div>` : "";
  const big =
    current === undefined
      ? '<div style="font-size:32px;font-weight:600;line-height:1.2">–</div>'
      : `<div title="${esc(current.toLocaleString(lang) + unit)}" style="font-size:32px;font-weight:600;line-height:1.2;font-variant-numeric:tabular-nums">` +
        `${esc(kpiNumber(current, lang, compact))}<span style="font-size:15px;font-weight:400;margin-left:2px">${esc(unit)}</span></div>`;
  // A number in % changes by points; a rate of a rate would be read as points.
  const percent = unit === "%";
  const rate = current !== undefined && previous !== undefined && !percent ? changeRate(current, previous) : undefined;
  const diff = current !== undefined && previous !== undefined ? signed(current - previous, lang, compact) + (percent ? "pt" : unit) : undefined;
  const change = diff
    ? `<div style="font-size:13px;opacity:.7;font-variant-numeric:tabular-nums">${esc(options.compareLabel ?? (lang.startsWith("ja") ? "前年比" : "vs previous year"))} ` +
      `<span style="white-space:nowrap">${esc(rate ? `${rate} (${diff})` : diff)}</span></div>`
    : "";
  return head + big + change;
};

type Params = ReadonlyMap<string, Param<unknown> | Selection>;

/**
 * The query of a KPI: the value and the number compared with, as one row. Params named in {"sql": ...} are written in
 * by `params`. A column next to an aggregate reads its first value, as SQL cannot select both without grouping.
 */
export const kpiQuery = (options: KpiOptions, filter: FilterExpr | null, params: (sql: string) => string = (s) => s): Query => {
  const { from, value, compare } = options;
  const v = channel(value, params);
  if (!v) throw new Error('A "kpi" input needs "value"');
  const c = channel(compare, params);
  const grouped = v.aggregate || c?.aggregate === true;
  const expr = (ch: { expr: ExprNode; aggregate: boolean }): ExprNode => (grouped && !ch.aggregate ? first(ch.expr) : ch.expr);
  return Query.from(from)
    .select({ value: expr(v), ...(c && { compare: expr(c) }) })
    .where(filter ?? [])
    .limit(1);
};

type Row = Record<string, unknown> | undefined;

/** A number (and the one compared with) of the rows the selection lets through, drawn by `draw` into `element` */
class NumberClient extends MosaicClient {
  private watched = new Set<Param<unknown>>();

  constructor(
    readonly element: HTMLElement,
    readonly options: KpiOptions,
    readonly params: Params,
    readonly draw: (row: Row) => string,
  ) {
    super(options.filterBy);
  }

  query(filter: FilterExpr | null = []): Query {
    return kpiQuery(this.options, filter, (sql) => writeParams(sql, this.params, this.watched, () => this.requestUpdate()));
  }

  queryResult(data: unknown): this {
    this.element.innerHTML = this.draw((data as { toArray(): Record<string, unknown>[] }).toArray()[0]);
    return this;
  }

  queryError(error: unknown): this {
    // A number of an earlier selection is not left on view.
    console.error(error);
    this.element.innerHTML = this.draw(undefined);
    return this;
  }
}

type Coordinator = { connect(c: MosaicClient): unknown };

/**
 * The element of a KPI input. Numbers are written in `locale`, or Japanese by default. `params` are the document's
 * Params and Selections by name, written in where {"sql": ...} names them.
 */
export const queriaKpi = (coordinator: Coordinator, options: KpiOptions, locale = "ja", params: Params = new Map()): HTMLElement => {
  const element = Object.assign(document.createElement("div"), { className: "queria-kpi-value" });
  coordinator.connect(new NumberClient(element, options, params, (row) => kpiHtml(num(row?.value), num(row?.compare), options, locale)));
  return element;
};

/** The HTML of an inline value. Escape both the data and the unit. */
export const valueHtml = (value: unknown, options: Pick<ValueOptions, "unit" | "compact">, lang: string): string =>
  esc(formatValue(value, options, lang));

/** The element of a value input: shown as its placeholder until the value is there. */
export const queriaValue = (coordinator: Coordinator, options: ValueOptions, locale = "ja", params: Params = new Map()): HTMLElement => {
  const element = Object.assign(document.createElement("span"), { className: "queria-value", textContent: options.placeholder ?? "" });
  element.style.fontVariantNumeric = "tabular-nums";
  coordinator.connect(new NumberClient(element, options as KpiOptions, params, (row) => {
    element.toggleAttribute("data-missing", row?.value == null);
    return valueHtml(row?.value, options, locale);
  }));
  return element;
};

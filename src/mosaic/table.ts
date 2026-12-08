// Mosaic's table input with Queria's cell text and stylesheet. Rows are fetched as they scroll into view (LIMIT and
// OFFSET) and a click on a header sorts by its column (ORDER BY): both are Mosaic's.
import { clausePoints, type MosaicClient } from "@uwdata/mosaic-core";
import { Table } from "@uwdata/mosaic-inputs";
import { Query } from "@uwdata/mosaic-sql";
import { bool, dateDay, float64, tableFromArrays, tableToIPC, timestamp, utf8, type DataType } from "@uwdata/flechette";
import { base64, type Answers } from "./connector.js";
import { wkbToWkt } from "./wkb.js";

// The last word of a column name that holds codes, IDs or dates written as integers (13101, 202401).
const CODE_WORDS = new Set(["code", "cd", "id", "no", "year", "yyyy", "month", "ym", "yyyymm", "ymd", "yyyymmdd", "fy", "nendo", "date"]);

/**
 * Whether a column holds codes, IDs or dates rather than quantities, by its name: the last word is one of
 * code, id, no, year, month, ym, yyyymm, date and the like (lg_code, survey_year, cityCode), or the name ends in
 * コード, 番号, 年月, 年度 or ID, or is 年 or 月. Integers in these columns are written without digit grouping.
 */
export const isCodeColumn = (name: string): boolean =>
  /(コード|番号|年月日?|年度|ID)$|^[年月]$/.test(name) ||
  CODE_WORDS.has(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").split(/[_\s.-]+/).pop()?.toLowerCase() ?? "");

const bigintSafe = (_: string, x: unknown) => (typeof x === "bigint" ? x.toString() : x);

// Every digit of the shortest text that reads back as the same number, grouped in the locale. Numbers that
// JavaScript writes with an exponent (under 1e-6, 1e21 and over) keep it, as do ones with more decimals than Intl
// takes.
const numberText = (v: number, grouping: boolean, locale: string | undefined): string => {
  const plain = String(v);
  const decimals = plain.split(".")[1]?.length ?? 0;
  return /[eE]|NaN|Infinity/.test(plain) || decimals > 20
    ? plain
    : v.toLocaleString(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouping });
};

// A date in ISO 8601: the day only for a DATE column, the time too for the others. A date JavaScript cannot hold
// (DuckDB's infinity, or a year past 275760) has no ISO text, and toISOString would throw.
const dateText = (d: Date, day: boolean): string => {
  if (Number.isNaN(d.getTime())) return String(d);
  const iso = d.toISOString();
  return day ? iso.slice(0, 10) : iso.replace(".000Z", "Z");
};

/**
 * A cell's text: numbers with every digit and with digit grouping, dates in ISO 8601, objects as JSON, NULL as empty.
 * Integers under 10,000 are not grouped, so years read as written; pass grouping false for a column of codes
 * (see isCodeColumn). Pass day true for a DATE column, whose dates are written without their time.
 */
export const cellText = (v: unknown, grouping = true, locale?: string, day = false): string =>
  v === null || v === undefined
    ? ""
    : typeof v === "number"
      ? numberText(v, grouping && !(Number.isInteger(v) && Math.abs(v) < 10000), locale)
      : typeof v === "bigint"
        ? v.toLocaleString(locale, { useGrouping: grouping && (v >= 10000n || v <= -10000n) })
        : v instanceof Date
          ? dateText(v, day)
          : typeof v === "object" ? JSON.stringify(v, bigintSafe) : String(v);

/** Whether a value is a web address that a cell shows as a link: http or https, with no spaces. */
export const isLink = (v: unknown): v is string => typeof v === "string" && /^https?:\/\/\S+$/i.test(v);

const link = (url: string): HTMLElement =>
  Object.assign(document.createElement("a"), { href: url, textContent: url, title: url, target: "_blank", rel: "noopener noreferrer" });

/**
 * The options of Mosaic's table input, as a spec writes them, and Queria's `pageSize`: the rows of a page, shown with
 * buttons to the previous and next pages in place of loading more rows on scroll. "auto" fits the rows to `height`.
 */
export type TableOptions = NonNullable<ConstructorParameters<typeof Table>[0]> & { pageSize?: number | "auto" };

// The height of a row and of the header (14px text at 1.5 lines, 6px padding above and below, 1px border) and of the
// pager, in pixels, to fit the rows of a page to a height
const ROW_HEIGHT = 34;
const PAGER_HEIGHT = 36;

/** The rows of a page: none without pageSize, and for "auto" the rows that fit the height below the header and pager */
export const pageSizeOf = (options: Pick<TableOptions, "pageSize" | "height">): number | undefined => {
  const { pageSize, height } = options;
  if (typeof pageSize === "number") return pageSize >= 1 ? Math.floor(pageSize) : undefined;
  if (pageSize !== "auto" || typeof height !== "number") return undefined;
  return Math.max(1, Math.floor((height - PAGER_HEIGHT - ROW_HEIGHT) / ROW_HEIGHT));
};

/** The pager of a paged table: the rows shown, and buttons to the previous and next pages */
type Pager = { element: HTMLElement; show(first: number, last: number, hasPrev: boolean, hasNext: boolean): void };

const pagerOf = (turn: (by: number) => void): Pager => {
  const element = Object.assign(document.createElement("div"), { className: "queria-table-pager" });
  const label = document.createElement("span");
  const button = (text: string, by: number) => {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: text });
    b.addEventListener("click", () => turn(by));
    return b;
  };
  const prev = button("‹", -1);
  const next = button("›", 1);
  prev.setAttribute("aria-label", "Previous page");
  next.setAttribute("aria-label", "Next page");
  element.append(label, prev, next);
  return {
    element,
    show: (first, last, hasPrev, hasNext) => {
      label.textContent = last < first ? "0" : `${first}–${last}`;
      prev.disabled = !hasPrev;
      next.disabled = !hasNext;
    },
  };
};

type Format = (v: unknown) => string | HTMLElement;

// A GEOMETRY column: DuckDB names its type GEOMETRY and sends its values as WKB, marked geoarrow.wkb in the Arrow field.
// `geometry` tells the mark of the rows fetched so far, as a table answered from a record names the column VARCHAR.
const cellOf = (column: string, locale: string | undefined, sqlType = "", geometry = () => false): Format => {
  const grouping = !isCodeColumn(column);
  const day = /^DATE$/i.test(sqlType.trim());
  const isGeometry = () => /^GEOMETRY\b/i.test(sqlType.trim()) || geometry();
  return (v) => {
    if (isLink(v)) return link(v);
    if (v instanceof Uint8Array && isGeometry()) {
      const wkt = wkbToWkt(v);
      if (wkt) return Object.assign(document.createElement("span"), { textContent: wkt, title: wkt });
    }
    const text = cellText(v, grouping, locale, day);
    // Mosaic sets a string with innerText, which turns line breaks into <br>. Text and JSON go in a span instead, so
    // they stay on one line, and its title shows the whole value where the cell ends it with an ellipsis.
    return typeof v === "string" || (typeof v === "object" && !(v instanceof Date))
      ? Object.assign(document.createElement("span"), { textContent: text, title: text })
      : text;
  };
};

/**
 * Mosaic's format for every column by its name: Mosaic asks `column in format`, then takes `format[column]`. A
 * function the options give for a column is kept; the other columns get Queria's text.
 */
const formatOf = (own: TableOptions["format"], locale: string | undefined): Record<string, Format> =>
  new Proxy({} as Record<string, Format>, {
    has: () => true,
    get: (_, key) => {
      const column = String(key);
      const f = own && Object.hasOwn(own, column) ? own[column] : undefined;
      return typeof f === "function" ? f : cellOf(column, locale);
    },
  });

// The rows a scroll fetches at least: Mosaic's rowBatch by default. A smaller rowBatch (the rows of a record) is for the
// first rows only.
const NEXT_BATCH = 100;

const GEOARROW_WKB = "geoarrow.wkb";

// Mosaic's table queries from the offset it last scrolled to, also when a selection or a param asks for the rows
// again, and then shows that batch as the first rows. A query that is not the next batch starts from the first row.
class QueriaTableInput extends Table {
  constructor(
    options: TableOptions,
    private readonly own: TableOptions["format"],
    private readonly locale: string | undefined,
    private readonly pageSize?: number,
  ) {
    super({ ...options, format: formatOf(own, locale) });
    this.first = this.limit;
  }

  // The page shown, from 0, and the pager, when the table has pages
  private page = 0;
  pager: Pager | undefined;
  // Set while a button turns the page. Any other query (a selection, a param or a sort) shows the first page.
  private turning = false;

  turn(by: number): void {
    if (!this.pageSize || this.isPending) return;
    this.page = Math.max(0, this.page + by);
    this.turning = true;
    try {
      this.requestQuery(this.query(this.filterBy?.predicate(this)));
    } finally {
      this.turning = false;
    }
  }

  // The rows of the first query. Later queries fetch at least NEXT_BATCH rows, so a table that starts from a few rows
  // of a record does not load the rest a few rows at a time.
  private readonly first: number;

  // The columns whose values come as WKB (GEOMETRY), from the Arrow fields of the rows fetched
  private readonly geometries = new Set<string>();

  // Mosaic's formats know a column only by its name. A DATE column writes its dates without the time; a TIMESTAMP
  // column keeps the time, also at midnight.
  override async prepare(): Promise<void> {
    await super.prepare();
    const formats = this.formats as Format[];
    this.formats = this.schema.map((s: { column: string; sqlType?: string }, i: number) =>
      typeof this.own?.[s.column] === "function"
        ? formats[i]
        : cellOf(s.column, this.locale, s.sqlType, () => this.geometries.has(s.column)),
    );
  }

  // Set while the table itself asks for the next batch. Any other query (a selection, a param or a sort asking for the
  // rows again) starts from the first row, and its rows replace the ones shown, also when a batch is still loading.
  private paging = false;

  override query(filter?: Parameters<Table["query"]>[0]): ReturnType<Table["query"]> {
    if (this.pageSize) {
      // One row past the page tells whether there is a next page
      if (!this.turning) this.page = 0;
      this.offset = this.page * this.pageSize;
      this.limit = this.pageSize + 1;
      this.isPending = false;
      const query = super.query(filter);
      this.offset = 0;
      return query;
    }
    if (!this.paging) {
      this.offset = 0;
      this.limit = this.first;
      this.isPending = false;
    }
    return super.query(filter);
  }

  override queryResult(data: Parameters<Table["queryResult"]>[0]): this {
    const fields: { name: string; metadata?: Map<string, string> | null }[] = data?.schema?.fields ?? [];
    for (const f of fields) if (f.metadata?.get("ARROW:extension:name") === GEOARROW_WKB) this.geometries.add(f.name);
    return super.queryResult(data);
  }

  // The first row of each batch fetched: batches after the first can hold more rows than it
  private starts(): number[] {
    const sizes = (this.data as { numRows: number }[]).map((d) => d.numRows);
    return sizes.map((_, i) => sizes.slice(0, i).reduce((a, b) => a + b, 0));
  }

  // Mosaic finds a row's batch by dividing by the batch size, which is the same for every batch only in Mosaic
  override clause(rows: number[] | null): ReturnType<Table["clause"]> {
    const starts = this.starts();
    const fields = (this.schema as { column: string }[]).map((s) => s.column);
    const values = rows?.map((row) => {
      const i = starts.findLastIndex((start) => start <= row);
      const { columns } = this.data[i] as { columns: Record<string, ArrayLike<unknown>> };
      return fields.map((f) => columns[f][row - starts[i]]);
    });
    return clausePoints(fields, values, { source: this });
  }

  // The first rows are fetched without the next batch, so a table answered from a record (tableAnswers) starts no
  // database until it is scrolled or sorted.
  override requestData(offset = 0): void {
    if (offset === 0) {
      this.offset = 0;
      this.requestQuery(this.query(this.filterBy?.predicate(this)));
      return;
    }
    this.paging = true;
    this.limit = Math.max(this.first, NEXT_BATCH);
    try {
      super.requestData(offset);
    } finally {
      this.paging = false;
    }
  }

  // Rows that do not fill the table give no scroll to load more on, such as a short record (tableAnswers with a
  // small rowBatch). The next rows are then fetched when the reader wheels or swipes over the table.
  override update(): this {
    super.update();
    if (this.pageSize) {
      // The row past the page is not shown. No rows load on scroll.
      const shown = [...this.body.children];
      const hasNext = shown.length > this.pageSize;
      shown.slice(this.pageSize).forEach((tr) => tr.remove());
      this.loaded = true;
      const first = this.page * this.pageSize;
      this.pager?.show(first + 1, first + Math.min(shown.length, this.pageSize), this.page > 0, hasNext);
      return this;
    }
    // Mosaic numbers the rows of a batch from the batch size times its place; number them from the rows before it
    const n = this.data.length - 1;
    const count = (this.data[n] as { numRows: number }).numRows;
    const start = this.starts()[n];
    [...this.body.children].slice(start, start + count).forEach((tr, i) => Object.assign(tr, { __row__: start + i }));
    const el = this.element;
    // One pair of listeners at a time: the ones of an earlier batch go before the next are added.
    const stop = () => {
      if (!this.loadMore) return;
      el.removeEventListener("wheel", this.loadMore);
      el.removeEventListener("touchmove", this.loadMore);
      el.removeEventListener("touchstart", this.touchStart);
      this.loadMore = undefined;
    };
    stop();
    if (!this.loaded && el.scrollHeight <= el.clientHeight) {
      this.loadMore = (event: Event) => {
        // A wheel down, or a finger moving up, asks for the rows below. Other directions ask for nothing.
        if (event instanceof WheelEvent && event.deltaY <= 0) return;
        if (event.type === "touchmove" && !this.swipedUp(event as TouchEvent)) return;
        stop();
        // The table was hidden or not yet on the page when the rows came, and now has a scroll: the scroll loads more
        if (el.scrollHeight > el.clientHeight) return;
        if (this.loaded || this.isPending) return;
        this.isPending = true;
        this.requestData(this.offset + this.limit);
      };
      el.addEventListener("wheel", this.loadMore, { passive: true });
      el.addEventListener("touchstart", this.touchStart, { passive: true });
      el.addEventListener("touchmove", this.loadMore, { passive: true });
    }
    return this;
  }

  private loadMore: ((event: Event) => void) | undefined;

  // Where the finger first touched, to tell a swipe up from a swipe down.
  private touchY: number | undefined;
  private readonly touchStart = (event: TouchEvent): void => {
    this.touchY = event.touches[0]?.clientY;
  };
  private swipedUp(event: TouchEvent): boolean {
    const y = event.touches[0]?.clientY;
    return this.touchY !== undefined && y !== undefined && y < this.touchY;
  }

  // A query that fails, such as a sort that a record without a fallback cannot answer, keeps the rows shown and stops
  // loading more on scroll until the rows are asked for again.
  override queryError(error: Parameters<Table["queryError"]>[0]): this {
    this.isPending = false;
    this.loaded = true;
    return super.queryError(error);
  }
}

const muted = "var(--queria-table-muted,color-mix(in srgb,currentColor 55%,transparent))";
const STYLE = `
.queria-table{font:var(--queria-table-font,14px/1.5 system-ui,sans-serif)}
.queria-table table{width:100%;border-collapse:separate;border-spacing:0}
.queria-table th,.queria-table td{box-sizing:border-box;padding:6px 12px;border-bottom:1px solid var(--queria-table-border,color-mix(in srgb,currentColor 15%,transparent));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:var(--queria-table-cell-width,24em);vertical-align:top}
.queria-table th{position:sticky;top:0;z-index:1;font-weight:600;text-align:left;cursor:pointer;background:var(--queria-table-header-background,Canvas)}
.queria-table th>span{color:${muted}}
.queria-table tbody tr:nth-child(even){background:var(--queria-table-stripe,color-mix(in srgb,currentColor 4%,transparent))}
.queria-table td:empty::after{content:var(--queria-table-null,"");color:${muted}}
.queria-table a{color:var(--queria-table-link,LinkText)}
.queria-table-pager{display:flex;align-items:center;justify-content:flex-end;gap:4px;height:${PAGER_HEIGHT}px;box-sizing:border-box;font:var(--queria-table-font,14px/1.5 system-ui,sans-serif);color:${muted}}
.queria-table-pager span{margin-right:8px;font-variant-numeric:tabular-nums}
.queria-table-pager button{font:inherit;color:inherit;background:none;border:1px solid var(--queria-table-border,color-mix(in srgb,currentColor 15%,transparent));border-radius:4px;width:28px;height:28px;cursor:pointer}
.queria-table-pager button:disabled{opacity:.4;cursor:default}`;

// A locale Intl takes, or undefined for the browser's: a lang such as "ja_JP" is not a language tag, and Intl throws on it.
const validLocale = (locale: string | undefined): string | undefined => {
  if (!locale) return undefined;
  try {
    return Intl.NumberFormat.supportedLocalesOf(locale).length > 0 ? locale : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Mosaic's table input ({"input": "table", "from", ...}) with Queria's look. Numbers keep every decimal digit and are
 * grouped from 10,000, except in columns named as codes, IDs or dates (isCodeColumn); http and https addresses are
 * links. The colors follow the page; --queria-table-border, --queria-table-muted, --queria-table-header-background,
 * --queria-table-stripe and --queria-table-link change them, --queria-table-font the font, --queria-table-null the
 * text of NULL (a CSS string, empty by default) and --queria-table-cell-width the widest a cell gets (24em). Numbers
 * are written in the locale `lang` names, the browser's by default or when Intl does not take it.
 */
export const queriaTable = (coordinator: { connect(c: MosaicClient): unknown }, options: TableOptions, lang?: string): HTMLElement => {
  const locale = validLocale(lang);
  const element = Object.assign(document.createElement("div"), { className: "queria-table" });
  element.append(Object.assign(document.createElement("style"), { textContent: STYLE }));
  const pageSize = pageSizeOf(options);
  if (!pageSize) {
    coordinator.connect(new QueriaTableInput({ ...options, element }, options.format, locale));
    return element;
  }
  // The pager goes below the rows, outside their scroll, within the height
  const height = typeof options.height === "number" ? Math.max(ROW_HEIGHT * 2, options.height - PAGER_HEIGHT) : undefined;
  const table = new QueriaTableInput({ ...options, element, rowBatch: pageSize, ...(height !== undefined && { height }) }, options.format, locale, pageSize);
  table.pager = pagerOf((by) => table.turn(by));
  const paged = Object.assign(document.createElement("div"), { className: "queria-table-paged" });
  paged.append(element, table.pager.element);
  coordinator.connect(table);
  return paged;
};

// The Arrow type a value of a DuckDB type is sent as. Mosaic reads every number as a JavaScript number and every date
// as a Date, so these are enough to show the same cells as DuckDB's answer.
// Lists, arrays and structs of these types (INTEGER[], TIMESTAMP[3]) are sent as text, as JSON.
const arrowType = (sqlType: string): DataType =>
  /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|FLOAT|REAL|DOUBLE|DECIMAL(\(\d+,\s*\d+\))?)$/.test(sqlType)
    ? float64()
    : sqlType === "BOOLEAN"
      ? bool()
      : sqlType === "DATE"
        ? dateDay()
        : /^TIMESTAMP(_S|_MS|_NS| WITH TIME ZONE)?$/.test(sqlType)
          ? timestamp()
          : utf8();

// A date or time as DuckDB writes it: a Date, milliseconds since 1970 (as Arrow rows give them), or text. Text with no
// offset ("2024-01-31 10:00:00") is UTC, as DuckDB's TIMESTAMP has no time zone and Mosaic shows it in UTC.
const dateValue = (v: unknown): Date => {
  if (v instanceof Date) return v;
  if (typeof v === "number" || typeof v === "bigint") return new Date(Number(v));
  const text = String(v);
  return new Date(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text) ? `${text.replace(" ", "T")}Z` : text);
};

const isDateType = (type: DataType): boolean => type.typeId === dateDay().typeId || type.typeId === timestamp().typeId;

// The DuckDB type of an Arrow type sent: Mosaic reads the type of the column from it, and fails on types it does not
// know (TIMESTAMP_S, UHUGEINT), so the answer names the type the values are sent as.
const sqlTypeOf = (type: DataType): string =>
  type.typeId === float64().typeId
    ? "DOUBLE"
    : type.typeId === bool().typeId
      ? "BOOLEAN"
      : type.typeId === dateDay().typeId
        ? "DATE"
        : type.typeId === timestamp().typeId
          ? "TIMESTAMP"
          : "VARCHAR";

const arrowValue = (type: DataType, v: unknown): unknown =>
  v === null || v === undefined
    ? null
    : type.typeId === utf8().typeId
      ? typeof v === "object" ? JSON.stringify(v, bigintSafe) : String(v)
      : type.typeId === float64().typeId
        ? Number(v)
        : type.typeId === bool().typeId
          ? typeof v === "string" ? /^true$/i.test(v) : Boolean(v)
          : isDateType(type)
            ? dateValue(v)
            : v;

const ipc = (columns: Record<string, unknown[]>, types: Record<string, DataType>): string =>
  base64(tableToIPC(tableFromArrays(columns, { types }), { format: "stream" }) ?? new Uint8Array());

/**
 * The answers to the first queries of a table input of `from` with these columns: the type of each column and the
 * first rows. Rows already at hand (such as a preview of the table) are then shown without a database; with
 * replayConnector and a fallback, a sort or a scroll past them runs on the fallback. `columns` are DuckDB types.
 * Pass at least `rowBatch` rows, or every row of the table: fewer rows read as the whole table, and the table input
 * then loads no more. The table input needs the same `rowBatch` and its `columns` in the same order; a `rowBatch`
 * under 100 is for these rows only, and a scroll past them fetches 100 rows at a time.
 */
export const tableAnswers = (
  from: string,
  columns: readonly { name: string; type: string }[],
  rows: readonly Record<string, unknown>[],
  { rowBatch = 100 }: { rowBatch?: number } = {},
): Answers => {
  const first = rows.slice(0, rowBatch);
  // A date column with a value that reads as no date (DuckDB's infinity) is sent as text, not as 1970-01-01
  const typeOf = (c: { name: string; type: string }): DataType => {
    const type = arrowType(c.type);
    if (!isDateType(type)) return type;
    const valid = first.every((r) => r[c.name] === null || r[c.name] === undefined || !Number.isNaN(dateValue(r[c.name]).getTime()));
    return valid ? type : utf8();
  };
  const types = Object.fromEntries(columns.map((c) => [c.name, typeOf(c)]));
  const describe = (c: { name: string; type: string }) => [
    // The query Mosaic sends for the type of one column (queryFieldInfo)
    String(Query.describe(Query.from({ source: from }).select({ column: c.name }, {}).groupby([]))),
    ipc({ column_name: [c.name], column_type: [sqlTypeOf(types[c.name])], null: ["YES"] }, { column_name: utf8(), column_type: utf8(), null: utf8() }),
  ];
  const select = Query.from(from).select(columns.map((c) => c.name)).where([]).orderby([]).limit(rowBatch).offset(0);
  const data = ipc(
    Object.fromEntries(columns.map((c) => [c.name, first.map((r) => arrowValue(types[c.name], r[c.name]))])),
    types,
  );
  return Object.fromEntries([...columns.map(describe), [String(select), data]]);
};


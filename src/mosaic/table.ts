// Mosaic's table input with Queria's cell text and stylesheet. Rows are fetched as they scroll into view (LIMIT and
// OFFSET) and a click on a header sorts by its column (ORDER BY): both are Mosaic's.
import { clausePoints, jsType, type Coordinator, type MosaicClient } from "@uwdata/mosaic-core";
import { Table } from "@uwdata/mosaic-inputs";
import { Query } from "@uwdata/mosaic-sql";
import { bool, dateDay, float64, tableFromArrays, tableToIPC, timestamp, utf8, type DataType } from "@uwdata/flechette";
import { base64 } from "../base64.js";
import type { Answers } from "./connector.js";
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

// Lists of numbers come as typed arrays, which JSON would write as objects ({"0":1,"1":2}).
const isTypedArray = (x: unknown): x is ArrayLike<unknown> => ArrayBuffer.isView(x) && !(x instanceof DataView);
const jsonSafe = (_: string, x: unknown) => (typeof x === "bigint" ? x.toString() : isTypedArray(x) ? Array.from(x) : x);

// Reuse Intl instances across cells without retaining an unbounded set of locales.
const numbers = new Map<string, Intl.NumberFormat>();
function numberFormat(locale: string | undefined, grouping: boolean, digits: number) {
  const key = `${locale ?? ""}:${grouping}:${digits}`;
  let format = numbers.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, { useGrouping: grouping, minimumFractionDigits: digits, maximumFractionDigits: digits });
    if (numbers.size >= 64) numbers.clear();
    numbers.set(key, format);
  }
  return format;
}

// Every digit of the shortest text that reads back as the same number, grouped in the locale. Numbers that
// JavaScript writes with an exponent (under 1e-6, 1e21 and over) keep it, as do ones with more decimals than Intl
// takes.
const numberText = (v: number, grouping: boolean, locale: string | undefined): string => {
  const plain = String(v);
  const decimals = plain.split(".")[1]?.length ?? 0;
  return /[eE]|NaN|Infinity/.test(plain) || decimals > 20
    ? plain
    : numberFormat(locale, grouping, decimals).format(v);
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
        ? numberFormat(locale, grouping && (v >= 10000n || v <= -10000n), 0).format(v)
        : v instanceof Date
          ? dateText(v, day)
          : typeof v === "object" ? JSON.stringify(v, jsonSafe) : String(v);

const pad = (n: number, digits = 2): string => String(n).padStart(digits, "0");

// A time of day or a length of time in microseconds, as DuckDB writes it: 01:02:03, or 01:02:03.5 with a fraction.
const timeText = (micros: number): string => {
  const rest = Math.abs(micros);
  const seconds = Math.floor(rest / 1e6);
  const fraction = pad(Math.floor(rest % 1e6), 6).replace(/0+$/, "");
  const clock = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map((n) => pad(n)).join(":");
  return `${micros < 0 ? "-" : ""}${clock}${fraction ? `.${fraction}` : ""}`;
};

// An INTERVAL, which comes as its months, days and nanoseconds: 13 months 17 days 01:00:00
const unitText = (n: number, unit: string): string => (n ? `${n} ${unit}${Math.abs(n) === 1 ? "" : "s"}` : "");
const intervalText = ([months, days, nanos]: Float64Array): string =>
  [unitText(months, "month"), unitText(days, "day"), nanos ? timeText(nanos / 1000) : ""].filter(Boolean).join(" ") || "00:00:00";

/** Whether a value is a web address that a cell shows as a link: http or https, with no spaces. */
export const isLink = (v: unknown): v is string => typeof v === "string" && /^https?:\/\/\S+$/i.test(v);

const link = (url: string): HTMLElement =>
  Object.assign(document.createElement("a"), { href: url, textContent: url, title: url, target: "_blank", rel: "noopener noreferrer" });

/** The options of Mosaic's table input, as a spec writes them */
export type TableOptions = NonNullable<ConstructorParameters<typeof Table>[0]> & { virtualRows?: boolean };

type Format = (v: unknown) => string | HTMLElement;

// A GEOMETRY column: DuckDB names its type GEOMETRY and sends its values as WKB, marked geoarrow.wkb in the Arrow field.
// `geometry` tells the mark of the rows fetched so far, as a table answered from a record names the column VARCHAR.
const cellOf = (column: string, locale: string | undefined, sqlType = "", geometry = () => false): Format => {
  const grouping = !isCodeColumn(column);
  const day = /^DATE$/i.test(sqlType.trim());
  const isGeometry = () => /^GEOMETRY\b/i.test(sqlType.trim()) || geometry();
  const isTime = /^TIME$/i.test(sqlType.trim());
  const isList = sqlType.trim().endsWith("]");
  return (v) => {
    if (isLink(v)) return link(v);
    if (isTime && (typeof v === "number" || typeof v === "bigint")) return timeText(Number(v));
    if (v instanceof Float64Array && !isList) return intervalText(v);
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

const isKnownType = (type: string): boolean => {
  try {
    return Boolean(jsType(type));
  } catch {
    return false;
  }
};

/**
 * A coordinator that names a column type Mosaic does not know (INTERVAL, TIMESTAMP_S, BIT) as VARCHAR. Mosaic throws on
 * such a type, and one column of it would leave the whole table out.
 */
const withKnownTypes = (coordinator: Coordinator): Coordinator =>
  new Proxy(coordinator, {
    get: (target, key) =>
      key === "query"
        ? async (...args: Parameters<Coordinator["query"]>) =>
            Array.from((await target.query(...args)) as Iterable<{ column_name: string; column_type: string; null: string }>, (d) => ({
              column_name: d.column_name,
              column_type: isKnownType(d.column_type) ? d.column_type : "VARCHAR",
              null: d.null,
            }))
        : Reflect.get(target, key, target),
  });

const GEOARROW_WKB = "geoarrow.wkb";

// Mosaic's table queries from the offset it last scrolled to, also when a selection or a param asks for the rows
// again, and then shows that batch as the first rows. A query that is not the next batch starts from the first row.
class QueriaTableInput extends Table {
  constructor(
    options: TableOptions,
    private readonly own: TableOptions["format"],
    private readonly locale: string | undefined,
  ) {
    super({ ...options, format: formatOf(own, locale) });
    this.first = this.limit;
    this.windowed = options.virtualRows === true && !options.format;
    if (this.windowed) {
      this.element.addEventListener("scroll", () => this.drawWindow(), { passive: true });
      this.body.classList.add("queria-window");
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
    const { coordinator } = this;
    // Mosaic's prepare takes the coordinator as it starts, to ask for the column types.
    if (coordinator) this.coordinator = withKnownTypes(coordinator);
    const prepared = super.prepare();
    this.coordinator = coordinator;
    await prepared;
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
    if (this.windowed && !this.isPending) {
      this.body.style.removeProperty("--before");
      this.body.style.removeProperty("--after");
      this.element.scrollTop = 0;
      this.offsets = [];
      this.total = 0;
      this.start = 0;
      this.rowHeight = 0;
      this.renderedTotal = -1;
    }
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

  // Batches remain in Mosaic for selections and reverse scrolling. Only the visible
  // slice and six extra rows on each side get cells. The first batch may be short.
  private readonly windowed: boolean;
  private offsets: number[] = [];
  private total = 0;
  private start = 0;
  private rowHeight = 0;
  private renderedTotal = -1;

  private makeRow(index: number, row = document.createElement("tr")) {
    const batch = this.offsets.findLastIndex(start => start <= index);
    const columns = this.data[batch].columns;
    Object.assign(row, { __row__: index });
    row.setAttribute("aria-rowindex", String(index + 2));
    for (let j = 0; j < this.schema.length; j++) {
      const value = columns[this.schema[j].column][index - this.offsets[batch]];
      const cell = row.cells[j] ?? row.insertCell();
      // Reuse cells and their text nodes when scrolling across a full window.
      // A link or NULL must never inherit text, a URL or a title from another row.
      const formatted: string | HTMLElement | null = value == null ? null
        : typeof value === "string" && !isLink(value) ? value : this.formats[j](value);
      if (typeof formatted === "string") {
        if (cell.firstChild?.nodeType === Node.TEXT_NODE) cell.firstChild.nodeValue = formatted;
        else cell.textContent = formatted;
        cell.title = formatted;
      } else {
        cell.removeAttribute("title");
        if (formatted) cell.replaceChildren(formatted);
        else cell.replaceChildren();
      }
    }
    return row;
  }

  private drawWindow() {
    const { body, element, total } = this;
    // Measure an actual single-line row (including fractional pixels). Detached
    // tables are measured again on the next scroll or page update.
    if (total && !body.firstChild) body.append(this.makeRow(0));
    const height = body.rows[0]?.getBoundingClientRect().height || this.rowHeight;
    const first = height ? Math.floor(element.scrollTop / height) : 0;
    // Start on an even index so alternating stripes keep their parity.
    const start = 2 * Math.floor(Math.max(0, Math.min(total - 1, first - 6)) / 2);
    // Before the first batch fills the viewport, clientHeight covers only the
    // header and the measurement row. Use Mosaic's configured pixel height.
    const viewport = Math.max(element.clientHeight, Number.parseFloat(element.style.maxHeight) || 0);
    const end = Math.min(total, height ? first + Math.ceil(viewport / height) + 7 : total);
    const oldEnd = this.start + body.rows.length;
    if (start === this.start && end === oldEnd && height === this.rowHeight && total === this.renderedTotal) return;
    this.renderedTotal = total;
    this.rowHeight = height;
    const top = document.createDocumentFragment();
    const bottom = document.createDocumentFragment();
    const spare: HTMLTableRowElement[] = [];
    const detach = (row: HTMLTableRowElement) => {
      row.remove();
      spare.push(row);
    };
    for (let i = this.start; i < Math.min(start, oldEnd); i++) detach(body.rows[0]);
    for (let i = oldEnd; i > Math.max(end, this.start); i--) detach(body.rows[body.rows.length - 1]);
    for (let i = start; i < Math.min(end, this.start); i++) top.append(this.makeRow(i, spare.pop()));
    for (let i = Math.max(start, oldEnd); i < end; i++) bottom.append(this.makeRow(i, spare.pop()));
    body.prepend(top);
    body.append(bottom);
    // Anchor horizontal positions to the first screen. Otherwise each new
    // window of values can shift the columns under the pointer.
    const header = this.tbl.tHead?.rows[0];
    if (height && header && total > end && !this.tbl.style.tableLayout) {
      const cells = Array.from<HTMLTableCellElement>(header.cells);
      const widths = cells.map(cell => cell.getBoundingClientRect().width);
      const width = this.tbl.getBoundingClientRect().width;
      if (width && widths.every(w => w > 0)) {
        cells.forEach((cell, i) => { cell.style.width = widths[i] + "px"; });
        this.tbl.style.width = width + "px";
        this.tbl.style.minWidth = "100%";
        this.tbl.style.tableLayout = "fixed";
      }
    }
    this.start = start;
    body.style.setProperty("--before", (start * height) + "px");
    body.style.setProperty("--after", ((total - end) * height) + "px");
  }

  // Rows that do not fill the table give no scroll to load more on, such as a short record (tableAnswers with a
  // small rowBatch). The next rows are then fetched when the reader wheels or swipes over the table.
  override update(): this {
    if (this.windowed) {
      const batch = this.data.at(-1);
      this.offsets.push(this.total);
      this.total += batch.numRows;
      this.loaded = batch.numRows < this.limit;
      this.tbl.setAttribute("aria-rowcount", String(this.total + 1));
      this.drawWindow();
      this.isPending = false;
    } else {
      super.update();
      const n = this.data.length - 1;
      const count = this.data[n].numRows;
      const start = this.starts()[n];
      for (let i = 0; i < count; i++) Object.assign(this.body.children[start + i], { __row__: start + i });
    }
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
.queria-window{overflow-anchor:none}
.queria-window::before,.queria-window::after{content:"";display:table-row}
.queria-window::before{height:var(--before,0px)}
.queria-window::after{height:var(--after,0px)}
.queria-table table{width:100%;border-collapse:separate;border-spacing:0}
.queria-table th,.queria-table td{box-sizing:border-box;padding:6px 12px;border-bottom:1px solid var(--queria-table-border,color-mix(in srgb,currentColor 15%,transparent));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:var(--queria-table-cell-width,24em);vertical-align:top}
.queria-table th{position:sticky;top:0;z-index:1;font-weight:600;text-align:left;cursor:pointer;background:var(--queria-table-header-background,Canvas)}
.queria-table th>span{color:${muted}}
.queria-table tbody tr:nth-child(even){background:var(--queria-table-stripe,color-mix(in srgb,currentColor 4%,transparent))}
.queria-table td:empty::after{content:var(--queria-table-null,"");color:${muted}}
.queria-table a{color:var(--queria-table-link,LinkText)}`;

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
  coordinator.connect(new QueriaTableInput({ ...options, element }, options.format, locale));
  return element;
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
      ? typeof v === "object" ? JSON.stringify(v, jsonSafe) : String(v)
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
  const { types, bytes } = encodeRows(columns, first);
  const describe = (c: { name: string; type: string }) => [
    // The query Mosaic sends for the type of one column (queryFieldInfo)
    String(Query.describe(Query.from({ source: from }).select({ column: c.name }, {}).groupby([]))),
    ipc({ column_name: [c.name], column_type: [sqlTypeOf(types[c.name])], null: ["YES"] }, { column_name: utf8(), column_type: utf8(), null: utf8() }),
  ];
  const select = Query.from(from).select(columns.map((c) => c.name)).where([]).orderby([]).limit(rowBatch).offset(0);
  const data = base64(bytes);
  return Object.fromEntries([...columns.map(describe), [String(select), data]]);
};


// Subsequent pages already have a schema. Avoid a describe query and an
// encoded response per field, plus the round trip through a base64 string.
function encodeRows(columns: readonly { name: string; type: string }[], first: readonly Record<string, unknown>[]) {
  // A date column with a value that reads as no date (DuckDB's infinity) is sent as text, not as 1970-01-01
  const typeOf = (c: { name: string; type: string }): DataType => {
    const type = arrowType(c.type);
    if (!isDateType(type)) return type;
    const valid = first.every((r) => r[c.name] === null || r[c.name] === undefined || !Number.isNaN(dateValue(r[c.name]).getTime()));
    return valid ? type : utf8();
  };
  const types = Object.fromEntries(columns.map((c) => [c.name, typeOf(c)]));
  const table = tableFromArrays(
    Object.fromEntries(columns.map((c) => [c.name, first.map((r) => arrowValue(types[c.name], r[c.name]))])),
    { types },
  );
  return { types, bytes: tableToIPC(table, { format: "stream" }) ?? new Uint8Array() };
}

export const tablePage = (...args: Parameters<typeof encodeRows>): Uint8Array => encodeRows(...args).bytes;

// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { Table } from "@uwdata/mosaic-inputs";
import type { MosaicClient } from "@uwdata/mosaic-core";
import { cellText, isCodeColumn, isLink, queriaTable } from "./table.js";

describe("cellText", () => {
  it("groups digits, writes objects as JSON and NULL as empty", () => {
    expect(cellText(1234567)).toBe((1234567).toLocaleString());
    expect(cellText({ a: [1], b: 2n })).toBe('{"a":[1],"b":"2"}');
    expect(cellText(2020)).toBe("2020");
    expect(cellText(null)).toBe("");
    expect(cellText("x")).toBe("x");
  });

  it("keeps every decimal digit", () => {
    expect(cellText(0.0004)).toBe("0.0004");
    expect(cellText(1 / 3)).toBe("0.3333333333333333");
    expect(cellText(1234567.891)).toBe((1234567).toLocaleString() + ".891");
  });

  it("keeps the exponent of very small and very large numbers", () => {
    expect(cellText(1e-7)).toBe("1e-7");
    expect(cellText(1.5e21)).toBe("1.5e+21");
  });

  it("writes bigints with every digit, and does not group codes", () => {
    expect(cellText(12345678901234567890n)).toBe((12345678901234567890n).toLocaleString());
    expect(cellText(202401, false)).toBe("202401");
    expect(cellText(13101n, false)).toBe("13101");
  });

  it("writes dates in ISO 8601, the day only for a DATE column", () => {
    expect(cellText(new Date(Date.UTC(2024, 0, 31)), true, undefined, true)).toBe("2024-01-31");
    expect(cellText(new Date(Date.UTC(2024, 0, 31)))).toBe("2024-01-31T00:00:00Z");
    expect(cellText(new Date(Date.UTC(2024, 0, 31, 9, 30)))).toBe("2024-01-31T09:30:00Z");
  });

  it("writes a date JavaScript cannot hold without throwing", () => {
    expect(cellText(new Date(NaN))).toBe("Invalid Date");
  });
});

it("reads codes, IDs and dates from the column name", () => {
  const codes = ["lg_code", "survey_year", "cityCode", "yyyymm", "id", "年月", "市区町村コード", "年", "年度"];
  const quantities = ["population", "count", "code_count", "2020年", "人口", "average"];
  expect(codes.filter(isCodeColumn)).toEqual(codes);
  expect(quantities.filter(isCodeColumn)).toEqual([]);
});

it("takes http and https addresses without spaces as links", () => {
  const links = ["https://gikai.team-mir.ai/bills/1", "http://example.com"];
  const others = ["gikai.team-mir.ai", "https://a b", "ftp://example.com", "see https://example.com", 1, null];
  expect(links.filter(isLink)).toEqual(links);
  expect(others.filter(isLink)).toEqual([]);
});

it("is Mosaic's table input with Queria's text for each column", () => {
  const clients: MosaicClient[] = [];
  const el = queriaTable({ connect: (c) => clients.push(c) }, { from: "t" });
  const table = clients[0];
  expect(table).toBeInstanceOf(Table);
  expect(el.className).toBe("queria-table");
  const format = (table as unknown as { format: Record<string, (v: unknown) => unknown> }).format;
  expect("lg_code" in format).toBe(true);
  expect(format.lg_code(13101)).toBe("13101");
  expect(format.population(13101)).toBe((13101).toLocaleString());
  const a = format.url("https://example.com/a");
  expect(a).toBeInstanceOf(HTMLAnchorElement);
  const text = format.note("a\nb") as HTMLElement;
  expect(text.textContent).toBe("a\nb");
  expect(text.title).toBe("a\nb");
});

it("keeps a format function the options give, and Queria's text for the other columns", () => {
  const clients: MosaicClient[] = [];
  queriaTable({ connect: (c) => clients.push(c) }, { from: "t", format: { pop: () => "own" } });
  const format = (clients[0] as unknown as { format: Record<string, (v: unknown) => unknown> }).format;
  expect(format.pop(1)).toBe("own");
  expect(format.lg_code(13101)).toBe("13101");
  expect(format.constructor(1)).toBe("1");
});

it("queries from the first row again unless it is fetching the next batch", () => {
  const clients: MosaicClient[] = [];
  queriaTable({ connect: (c) => clients.push(c) }, { from: "t" });
  const table = clients[0] as Table;
  table.schema = [{ column: "a" }] as never;
  table.offset = 200;
  expect(String(table.query([]))).not.toMatch(/OFFSET 200/);
  expect(table.offset).toBe(0);
  // A selection while a batch is loading: its rows replace the ones shown
  table.isPending = true;
  table.offset = 100;
  expect(String(table.query([]))).not.toMatch(/OFFSET 100/);
  expect(table.isPending).toBe(false);
  const sent: string[] = [];
  table.requestQuery = ((q: unknown) => sent.push(String(q))) as never;
  table.requestData(100);
  expect(sent[0]).toMatch(/OFFSET 100/);
});

it("writes numbers in the locale it is given", () => {
  expect(cellText(1234567.5, true, "de-DE")).toBe("1.234.567,5");
  const clients: MosaicClient[] = [];
  queriaTable({ connect: (c) => clients.push(c) }, { from: "t" }, "de-DE");
  const format = (clients[0] as unknown as { format: Record<string, (v: unknown) => unknown> }).format;
  expect(format.population(1234567)).toBe("1.234.567");
});

it("writes numbers in the browser's locale when the lang is not a language tag", () => {
  const clients: MosaicClient[] = [];
  queriaTable({ connect: (c) => clients.push(c) }, { from: "t" }, "ja_JP");
  const format = (clients[0] as unknown as { format: Record<string, (v: unknown) => unknown> }).format;
  expect(format.population(1234567)).toBe((1234567).toLocaleString());
});

it("keeps its rows and stops loading on scroll when a query fails", () => {
  const clients: MosaicClient[] = [];
  queriaTable({ connect: (c) => clients.push(c) }, { from: "t" });
  const table = clients[0] as unknown as { isPending: boolean; loaded: boolean; queryError: (e: Error) => unknown };
  table.isPending = true;
  table.queryError(new Error("No recorded answer"));
  expect(table.isPending).toBe(false);
  expect(table.loaded).toBe(true);
});

it("shows the first rows from tableAnswers without a database", async () => {
  const { Coordinator } = await import("@uwdata/mosaic-core");
  const { replayConnector } = await import("./connector.js");
  const { tableAnswers } = await import("./table.js");
  const columns = [
    { name: "lg_code", type: "VARCHAR" },
    { name: "population", type: "BIGINT" },
    { name: "day", type: "DATE" },
  ];
  const rows = [
    { lg_code: "13101", population: 66000, day: "2024-01-31" },
    { lg_code: "13102", population: null, day: null },
  ];
  const answers = tableAnswers("db.main.t", columns, rows);
  const missed: string[] = [];
  const connector = replayConnector(answers, {
    fallback: { query: async ({ sql }: { sql: string }) => (missed.push(sql), Promise.reject(new Error(sql))) } as never,
  });
  const coordinator = new Coordinator(connector, { logger: null });
  const el = queriaTable(coordinator, { from: "db.main.t", columns: columns.map((c) => c.name) });
  for (let i = 0; i < 50 && el.querySelectorAll("tbody tr").length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  expect(missed).toEqual([]);
  // jsdom keeps innerText, which Mosaic sets for plain text, apart from the cell's text
  const cells = [...el.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent || td.innerText));
  expect(cells).toEqual([
    ["13101", (66000).toLocaleString(), "2024-01-31"],
    ["13102", "", ""],
  ]);
});

it("asks for the next rows on a wheel when the rows do not fill the table", async () => {
  const { Coordinator } = await import("@uwdata/mosaic-core");
  const { replayConnector } = await import("./connector.js");
  const { tableAnswers } = await import("./table.js");
  const columns = [{ name: "id", type: "BIGINT" }];
  const rows = Array.from({ length: 10 }, (_, id) => ({ id }));
  const asked: string[] = [];
  const connector = replayConnector(tableAnswers("t", columns, rows, { rowBatch: 10 }), {
    fallback: { query: async ({ sql }: { sql: string }) => (asked.push(sql), new Promise(() => {})) } as never,
  });
  const el = queriaTable(new Coordinator(connector, { logger: null }), { from: "t", columns: ["id"], rowBatch: 10 });
  for (let i = 0; i < 50 && el.querySelectorAll("tbody tr").length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  expect(asked).toEqual([]);
  el.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  await new Promise((r) => setTimeout(r, 50));
  expect(asked).toEqual([]);
  el.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
  for (let i = 0; i < 50 && asked.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  expect(asked.some((sql) => /LIMIT 100 OFFSET 10/.test(sql))).toBe(true);
});

it("sends the dates and times of tableAnswers as DuckDB gives them, and lists as text", async () => {
  const { decodeIPC } = await import("@uwdata/mosaic-core");
  const { tableAnswers } = await import("./table.js");
  const columns = [
    { name: "ts", type: "TIMESTAMP" },
    { name: "day", type: "DATE" },
    { name: "ids", type: "INTEGER[]" },
  ];
  const answers = tableAnswers("t", columns, [{ ts: "2024-01-31 10:00:00", day: Date.UTC(2024, 0, 31), ids: [1, 2] }]);
  const select = Object.keys(answers).find((sql) => sql.startsWith("SELECT"))!;
  const [row] = decodeIPC(Uint8Array.from(atob(answers[select]), (c) => c.charCodeAt(0))).toArray();
  expect(row).toEqual({ ts: new Date("2024-01-31T10:00:00Z"), day: new Date("2024-01-31T00:00:00Z"), ids: "[1,2]" });
});

it("names the types Mosaic knows, and sends dates that read as no date and booleans written as text as they are", async () => {
  const { decodeIPC } = await import("@uwdata/mosaic-core");
  const { tableAnswers } = await import("./table.js");
  const columns = [
    { name: "ts", type: "TIMESTAMP_S" },
    { name: "day", type: "DATE" },
    { name: "ok", type: "BOOLEAN" },
  ];
  const answers = tableAnswers("t", columns, [{ ts: "2024-01-31 10:00:00", day: "infinity", ok: "false" }]);
  const read = (sql: string) => decodeIPC(Uint8Array.from(atob(answers[sql]), (c) => c.charCodeAt(0))).toArray();
  const types = Object.keys(answers).filter((sql) => !sql.startsWith("SELECT")).map((sql) => read(sql)[0].column_type);
  expect(types).toEqual(["TIMESTAMP", "VARCHAR", "BOOLEAN"]);
  const select = Object.keys(answers).find((sql) => sql.startsWith("SELECT"))!;
  expect(read(select)[0]).toEqual({ ts: new Date("2024-01-31T10:00:00Z"), day: "infinity", ok: false });
});

it("keeps the time of a TIMESTAMP at midnight and asks for more rows on a swipe up only", async () => {
  const { Coordinator } = await import("@uwdata/mosaic-core");
  const { replayConnector } = await import("./connector.js");
  const { tableAnswers } = await import("./table.js");
  const columns = [{ name: "at", type: "TIMESTAMP" }];
  const rows = Array.from({ length: 10 }, () => ({ at: "2024-01-31 00:00:00" }));
  const asked: string[] = [];
  const connector = replayConnector(tableAnswers("t", columns, rows, { rowBatch: 10 }), {
    fallback: { query: async ({ sql }: { sql: string }) => (asked.push(sql), new Promise(() => {})) } as never,
  });
  const el = queriaTable(new Coordinator(connector, { logger: null }), { from: "t", columns: ["at"], rowBatch: 10 });
  for (let i = 0; i < 50 && el.querySelectorAll("tbody tr").length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  const td = el.querySelector("tbody td") as HTMLElement;
  expect(td.textContent || td.innerText).toBe("2024-01-31T00:00:00Z");
  const touch = (type: string, clientY: number) => {
    const event = new Event(type);
    Object.defineProperty(event, "touches", { value: [{ clientY }] });
    el.dispatchEvent(event);
  };
  touch("touchstart", 100);
  touch("touchmove", 150);
  await new Promise((r) => setTimeout(r, 50));
  expect(asked).toEqual([]);
  touch("touchmove", 50);
  for (let i = 0; i < 50 && asked.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  expect(asked.some((sql) => /OFFSET 10/.test(sql))).toBe(true);
});

it("fetches 100 rows at a time past the first rows of a record, and numbers the rows across batches", async () => {
  const { Coordinator } = await import("@uwdata/mosaic-core");
  const { replayConnector } = await import("./connector.js");
  const { tableAnswers } = await import("./table.js");
  const { tableFromArrays, tableToIPC } = await import("@uwdata/flechette");
  const columns = [{ name: "id", type: "BIGINT" }];
  const asked: string[] = [];
  const batch = (from: number, n: number) => tableFromArrays({ id: Float64Array.from({ length: n }, (_, i) => from + i) });
  const connector = replayConnector(tableAnswers("t", columns, Array.from({ length: 10 }, (_, id) => ({ id })), { rowBatch: 10 }), {
    fallback: {
      query: async ({ sql }: { sql: string }) => {
        asked.push(sql);
        const [, limit, offset] = /LIMIT (\d+) OFFSET (\d+)/.exec(sql) ?? [];
        return tableToIPC(batch(Number(offset), Number(offset) < 150 ? Number(limit) : 0), { format: "stream" });
      },
    } as never,
  });
  const el = queriaTable(new Coordinator(connector, { logger: null }), { from: "t", columns: ["id"], rowBatch: 10 });
  for (let i = 0; i < 50 && el.querySelectorAll("tbody tr").length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  el.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
  for (let i = 0; i < 50 && el.querySelectorAll("tbody tr").length <= 10; i++) await new Promise((r) => setTimeout(r, 10));
  expect(asked.filter((sql) => sql.startsWith("SELECT")).map((sql) => /LIMIT \d+ OFFSET \d+/.exec(sql)?.[0])).toContain("LIMIT 100 OFFSET 10");
  const trs = [...el.querySelectorAll("tbody tr")] as (Element & { __row__?: number })[];
  expect(trs.length).toBe(110);
  expect(trs.map((tr) => tr.__row__)).toEqual(trs.map((_, i) => i));
});

it("shows GEOMETRY values as WKT", async () => {
  const { tableFromArrays, tableToIPC, binary } = await import("@uwdata/flechette");
  const { Coordinator } = await import("@uwdata/mosaic-core");
  const { replayConnector } = await import("./connector.js");
  const { tableAnswers } = await import("./table.js");
  const point = Uint8Array.from("01010000006666666666766140cdcccccccccc4140".match(/../g)!, (b) => parseInt(b, 16));
  const table = tableFromArrays({ geom: [point] }, { types: { geom: binary() } });
  table.schema.fields[0] = { ...table.schema.fields[0], metadata: new Map([["ARROW:extension:name", "geoarrow.wkb"]]) };
  // The first rows come from a record that names the column VARCHAR; the rows of a sort come from DuckDB as WKB
  const connector = replayConnector(tableAnswers("t", [{ name: "geom", type: "VARCHAR" }], [{ geom: "POINT (1 2)" }]), {
    fallback: { query: async () => tableToIPC(table, { format: "stream" }) } as never,
  });
  const el = queriaTable(new Coordinator(connector, { logger: null }), { from: "t", columns: ["geom"] });
  for (let i = 0; i < 50 && el.querySelectorAll("tbody tr").length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  expect(el.querySelector("tbody td")?.textContent).toBe("POINT (1 2)");
  (el.querySelector("th") as HTMLElement).click();
  for (let i = 0; i < 50 && el.querySelector("tbody td")?.textContent === "POINT (1 2)"; i++) await new Promise((r) => setTimeout(r, 10));
  expect(el.querySelector("tbody td")?.textContent).toBe("POINT (139.7 35.6)");
});

describe("windowed tables", () => {
  it("keeps logical indices across uneven pages, jumps, reverse scroll and reset", async () => {
    const { Coordinator } = await import("@uwdata/mosaic-core");
    const { replayConnector } = await import("./connector.js");
    const { tableAnswers } = await import("./table.js");
    const columns = [{ name: "id", type: "BIGINT" }, { name: "note", type: "VARCHAR" }];
    const rows = Array.from({ length: 210 }, (_, id) => ({ id, note: id === 0 ? "https://example.org/" : id === 1 ? null : "Row " + id }));
    const page = (start: number, size: number) => tableAnswers("t", columns, rows.slice(start, start + size), { rowBatch: size });
    const answers = page(0, 10);
    const [first, bytes] = Object.entries(answers).find(([sql]) => sql.startsWith("SELECT"))!;
    answers[first.replace(" LIMIT", ' ORDER BY "id" LIMIT')] = bytes;
    for (const start of [10, 110, 210]) {
      const [sql, bytes] = Object.entries(page(start, 100)).find(([key]) => key.startsWith("SELECT"))!;
      answers[sql.replace(/OFFSET 0$/, "OFFSET " + start)] = bytes;
    }
    const coordinator = new Coordinator(replayConnector(answers), { logger: null });
    const el = queriaTable(coordinator, { from: "t", columns: ["id", "note"], height: 300, rowBatch: 10, virtualRows: true });
    const table = el.querySelector("table")!;
    const body = table.tBodies[0];
    Object.defineProperties(el, {
      clientHeight: { get: () => Math.min(300, (body.rows.length + 1) * 30) },
      scrollHeight: { get: () => Number(table.getAttribute("aria-rowcount")) * 30 },
    });
    const wait = async (count: number) => {
      for (let i = 0; i < 60 && table.getAttribute("aria-rowcount") !== String(count + 1); i++)
        await new Promise(r => setTimeout(r, 10));
      expect(table.getAttribute("aria-rowcount")).toBe(String(count + 1));
    };
    const scroll = (y: number) => {
      el.scrollTop = y;
      el.dispatchEvent(new Event("scroll"));
    };
    await wait(10);
    const original = HTMLTableRowElement.prototype.getBoundingClientRect;
    HTMLTableRowElement.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 400, 30);
    try {
      scroll(0);
      expect(body.rows.length).toBe(10);
      scroll(30);
      await wait(110);
      expect(body.rows.length).toBeLessThan(25);
      const recycled = body.rows[0].cells[1];
      expect(recycled.querySelector("a")).toBeTruthy();
      const kept = body.rows[9];
      scroll(300);
      expect(body.contains(kept)).toBe(true);
      expect(body.contains(recycled)).toBe(true);
      expect(recycled.querySelector("a")).toBeNull();
      expect(recycled.title).toBe(recycled.textContent);
      scroll(3030);
      await wait(210);
      scroll(4050);
      expect(body.rows.length).toBeLessThan(25);
      for (const row of body.rows) {
        const index = Number(row.getAttribute("aria-rowindex")) - 2;
        expect(row.cells[0].textContent).toBe(String(index));
        expect(row.cells[1].textContent).toBe("Row " + index);
        expect(Reflect.get(row, "__row__")).toBe(index);
      }
      scroll(0);
      expect(body.rows[0].cells[0].textContent).toBe("0");
      expect(body.rows[0].cells[1].querySelector("a")?.href).toBe("https://example.org/");
      expect(body.rows[1].cells[1].title).toBe("");
      expect(body.rows[1].cells[1].childNodes.length).toBe(0);
      expect(body.rows[11].cells[1].textContent).toBe("Row 11");
      expect(body.style.getPropertyValue("--before")).toBe("0px");
      scroll(1350);
      table.querySelector("th")!.click();
      await wait(10);
      expect(el.scrollTop).toBe(0);
      expect(body.rows.length).toBe(10);
      expect(body.style.getPropertyValue("--after")).toBe("0px");
    } finally {
      HTMLTableRowElement.prototype.getBoundingClientRect = original;
    }
  });
  it("does not mix locales, fractions, grouping or integer precision", () => {
    for (const locale of ["en-US", "hi-IN", "de-DE", "ar"]) {
      for (const value of [1234567.89, -0, 1234567, 12345678901234567890n, 1234567.012345]) {
        for (const grouping of [true, false]) {
          const digits = String(value).split(".")[1]?.length ?? 0;
          expect(cellText(value, grouping, locale)).toBe(new Intl.NumberFormat(locale, {
            useGrouping: grouping && value !== 0,
            minimumFractionDigits: digits, maximumFractionDigits: digits,
          }).format(value));
        }
      }
    }
  });
});

it("encodes subsequent pages like the initial Arrow response without descriptions", async () => {
  const { tableAnswers, tablePage } = await import("./table.js");
  const fields = [{ name: "label", type: "VARCHAR" }, { name: "day", type: "DATE" }];
  for (const rows of [[], [{ label: "東京", day: "2024-02-29" }], [{ label: null, day: "infinity" }]]) {
    const answers = tableAnswers("t", fields, rows);
    const data = Object.entries(answers).find(([sql]) => sql.startsWith("SELECT"))?.[1];
    expect(btoa(String.fromCharCode(...tablePage(fields, rows)))).toBe(data);
  }
});

it("draws a table with a column of a type Mosaic does not know, and writes times, intervals and lists", async () => {
  const types: Record<string, string> = { i: "INTERVAL", t: "TIME", l: "INTEGER[]", d: "DOUBLE[]" };
  const clients: MosaicClient[] = [];
  queriaTable({ connect: (c) => clients.push(c) }, { from: "x", columns: Object.keys(types) });
  const table = clients[0] as Table;
  const query = async (q: unknown) => {
    const name = /"(\w)" AS "column"/.exec(String(q))?.[1] ?? "";
    return [{ column_name: "column", column_type: types[name], null: "YES" }];
  };
  const coordinator = { query };
  table.coordinator = coordinator as never;
  await table.prepare();
  expect(table.coordinator).toBe(coordinator);
  const [i, t, l, d] = (table as unknown as { formats: ((v: unknown) => string | HTMLElement)[] }).formats;
  const text = (v: string | HTMLElement) => (typeof v === "string" ? v : v.textContent);
  expect(text(i(Float64Array.of(13, 17, 3.6e12)))).toBe("13 months 17 days 01:00:00");
  expect(text(i(Float64Array.of(0, -1, -5.4e12)))).toBe("-1 day -01:30:00");
  expect(text(t(3723500000))).toBe("01:02:03.5");
  expect(text(l(Int32Array.of(1, 2)))).toBe("[1,2]");
  expect(text(d(Float64Array.of(1, 2, 3)))).toBe("[1,2,3]");
});

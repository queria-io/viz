// @vitest-environment jsdom
import { Table, tableFromArrays, tableToIPC } from "@uwdata/flechette";
import type { Connector } from "@uwdata/mosaic-core";
import { afterEach, expect, it, vi } from "vitest";
import { renderSpec as native } from "../spec.js";
import { renderSpec as viewer } from "../viewer.js";
import * as renderer from "./plot-api.js";
import { startDoc } from "./render.js";

afterEach(() => vi.unstubAllGlobals());

const ipc = (table: Table) => tableToIPC(table, { format: "stream" }) as Uint8Array;

/** The SQL two marks over a table of `count` rows send, drawn at a width */
const sent = async (count: number, width: number, ratio: number, { consolidate, mark = "lineY" }: { consolidate?: boolean; mark?: string } = {}): Promise<string[]> => {
  vi.stubGlobal("devicePixelRatio", ratio);
  const seen: string[] = [];
  const answer = (sql: string) => {
    if (/^DESC/.test(sql)) return ipc(tableFromArrays({ column_name: ["column"], column_type: ["DOUBLE"], null: ["YES"] }));
    if (/count\(/.test(sql)) return ipc(tableFromArrays({ count: [count], min: [2000], max: [2025] }));
    return ipc(tableFromArrays({ year: [2000], a: [1], b: [2], col0: [2000], col1: [1], col2: [2] }));
  };
  const connector = { query: async ({ type, sql }: { type: string; sql: string }) => (type === "exec" ? undefined : (seen.push(sql), answer(sql))) } as unknown as Connector;
  const app = startDoc({ t: { type: "table", query: "SELECT * FROM x" } }, {}, { renderer, connector, schema: "q_t", tone: "light", font: "sans-serif", consolidate });
  const line = (y: string) => ({ mark, data: { from: "t" }, x: "year", y });
  await app.draw([{ el: document.createElement("div"), spec: { plot: [line("a"), line("b")], width } }]);
  await app.settled();
  app.finalize();
  return seen.filter((sql) => !/^DESC|count\(/.test(sql)).sort();
};

it("thins long lines with the same SQL on every screen", async () => {
  const wide = await sent(100_000, 1100, 1);
  expect(wide).toHaveLength(2);
  expect(wide.join()).toContain("arg_min");
  expect(await sent(100_000, 340, 3)).toEqual(wide);
});

it("thins lines on a narrow screen only where it does on a wide one", async () => {
  const wide = await sent(8_000, 1100, 1);
  expect(wide.join()).not.toContain("arg_min");
  expect(await sent(8_000, 340, 1)).toEqual(wide);
});

it("keeps the queries of one moment apart where they are recorded", async () => {
  expect((await sent(10, 640, 1, { mark: "dot" })).join()).toContain('"col0"');
  expect(await sent(10, 640, 1, { mark: "dot", consolidate: false })).toEqual(['SELECT "year", "a" FROM "t" AS "source"', 'SELECT "year", "b" FROM "t" AS "source"']);
});

it("does not install the document width rule on native Mosaic marks", async () => {
  const { ConnectedMark } = await import("@uwdata/mosaic-plot");
  const native = ConnectedMark.prototype.query;
  await sent(100_000, 340, 3);
  expect(ConnectedMark.prototype.query).toBe(native);
});

for (const [name, render] of [["spec", native], ["viewer", viewer]] as const) {
  it.each(["lineY", "lineX"] as const)(`renders inline %s rows through /${name} without ordering a null SQL query`, async mark => {
    const el = document.createElement("div");
    const data = [{ month: 1, n: 10 }, { month: 2, n: 20 }, { month: 3, n: 15 }];
    const query = vi.fn(async (): Promise<never> => { throw Error("Unexpected query"); });
    const view = await render(el, { plot: [{ mark, data, x: "month", y: "n" }] }, { connector: { query } });
    try {
      await view.settled();
      const path = el.querySelector('g[aria-label="line"] path')?.getAttribute("d");
      expect(path?.match(/[ML]/g)).toHaveLength(data.length);
      expect(query).not.toHaveBeenCalled();
    } finally {
      view.finalize();
    }
  });
}

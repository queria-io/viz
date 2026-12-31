// @vitest-environment jsdom
import { createRequire } from "node:module";
import { createDuckDB, NODE_RUNTIME, VoidLogger } from "@duckdb/duckdb-wasm/blocking";
import { tableFromIPC } from "@uwdata/flechette";
import { expect, it, vi } from "vitest";
import { renderDoc, type Doc } from "./doc.js";
import { base64 } from "./connector.js";

it("replays hits without SQL, then restores typed tables once without running the sources", async () => {
  const mainModule = createRequire(import.meta.url).resolve("@duckdb/duckdb-wasm/dist/duckdb-base.wasm");
  const db = await createDuckDB({ base: { mainModule, mainWorker: "" } }, new VoidLogger(), NODE_RUNTIME);
  await db.instantiate();
  db.open({ query: { castDecimalToDouble: false } });
  const conn = db.connect();
  const arrow = vi.fn(async (sql: string) => conn.useUnsafe((bindings, id) => bindings.runQuery(id, sql)));
  const loadTable = vi.fn(async (name: string, ipc: Uint8Array) => {
    conn.insertArrowFromIPCStream(ipc, { name, create: true });
  });
  const sources = vi.fn(async () => []);
  const releaseSchema = vi.fn(async (_schema: string) => {});
  const open = vi.fn(async () => ({ arrow, loadTable, releaseSchema }));
  const doc: Doc = {
    data: {
      input: {
        type: "table",
        query: "SELECT 0.125::DOUBLE AS n, DATE '2026-01-02' AS day, 1234567890123456.78::DECIMAL(18,2) AS amount",
      },
      unused: { type: "table", query: "SELECT * FROM input WHERE false" },
    },
    blocks: [{ type: "spec", id: "total", spec: { input: "kpi", from: "input", value: { sum: "n" } } }],
  };
  const el = document.createElement("div");
  try {
    const first = await renderDoc(el, doc, { connection: { arrow, sources }, record: true });
    await first.settled();
    const recorded = await first.recorded();
    const text = el.textContent;
    first.finalize();
    expect(Object.keys(recorded.tables!).sort()).toEqual(["input", "unused"]);
    expect(recorded.tables!.input).toBe(base64(await arrow('SELECT * FROM "input" LIMIT 10001')));
    expect(Object.keys(recorded.answers).some(q => q.includes("10001"))).toBe(false);
    expect(tableFromIPC(Uint8Array.from(atob(recorded.tables!.unused), c => c.charCodeAt(0))).numRows).toBe(0);
    conn.query("DROP TABLE unused; DROP TABLE input");
    arrow.mockClear();
    const replay = await renderDoc(el, doc, { recorded: JSON.parse(JSON.stringify(recorded)), tableConnection: open });
    await replay.settled();
    expect(el.textContent).toBe(text);
    expect(open).not.toHaveBeenCalled();
    expect(arrow).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([
      replay.query("SELECT n, CAST(day AS VARCHAR) AS d, CAST(amount AS VARCHAR) AS v FROM input"),
      replay.query("SELECT COUNT(*) AS n FROM unused"),
    ]);
    expect(a).toMatchObject([{ n: 0.125, d: "2026-01-02", v: "1234567890123456.78" }]);
    expect(b).toMatchObject([{ n: 0 }]);
    expect(open).toHaveBeenCalledOnce();
    expect(loadTable).toHaveBeenCalledTimes(2);
    expect(arrow.mock.calls.some(([q]) => q.includes("CREATE"))).toBe(false);
    replay.finalize();
    await Promise.resolve();
    expect(releaseSchema).toHaveBeenCalledWith(expect.stringMatching(/^q_replay_/));
    for (const count of [10000, 10001]) {
      const view = await renderDoc(el, {
        ...doc,
        data: { ...doc.data, more: { type: "table", query: "SELECT * FROM range(" + count + ")" } },
      }, { connection: { arrow, sources }, record: true });
      const result = await view.recorded();
      expect(Object.keys(result.answers).length).toBeGreaterThan(0);
      if (count === 10001) expect(result).not.toHaveProperty("tables");
      else expect(Object.keys(result.tables!)).toHaveLength(3);
      view.finalize();
    }
  } finally {
    conn.close();
    db.reset();
  }
}, 30000);

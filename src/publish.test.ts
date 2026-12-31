import { createRequire } from "node:module";
import { createDuckDB, NODE_RUNTIME, VoidLogger } from "@duckdb/duckdb-wasm/blocking";
import { tableFromArrays, tableToIPC } from "@uwdata/flechette";
import { expect, it, vi } from "vitest";
import type { Doc } from "./mosaic/doc.js";
import { publishAggregates, readAggregates } from "./publish.js";

const doc: Doc = {
  data: { prices: { type: "table", query: "SELECT region, price FROM land JOIN codes USING (city)" } },
  blocks: [{
    id: "chart", type: "spec",
    spec: { plot: [{ mark: "barY", data: { from: "prices" }, x: "region", y: { sum: "price" } }] },
  }],
};

function setup() {
  const saved = new Map<string, string>();
  const store = {
    get: async (key: string) => saved.get(key) ?? null,
    put: async (key: string, value: string) => { saved.set(key, value); },
  };
  const commits = { "demo/land": "a", "demo/codes": "b" };
  const sources = vi.fn(async () => [
    { qualified_name: "demo/land", catalog_url: "https://data.example/land/rest/" + commits["demo/land"] },
    { qualified_name: "demo/codes", catalog_url: "https://data.example/codes/metadata.db?v=" + commits["demo/codes"] },
  ]);
  const arrow = vi.fn(async (_sql: string) => tableToIPC(tableFromArrays({
    region: ["O'Brien", "02", "03"], viz_sum_price: [-42n, 12000000000n, null],
  }), { format: "stream" })!);
  const connect = vi.fn(() => ({ sources, arrow }));
  return { namespace: "dashboard", commits, store, connect, saved, sources, arrow };
}

it("publishes once and reads from a different store handle before connecting", async () => {
  const options = setup();
  const first = await publishAggregates(doc, options);
  expect(first.reused).toBe(false);
  expect(options.arrow.mock.calls[0][0]).toContain('GROUP BY "region"');
  expect(first.json).not.toContain("JOIN codes");
  const hit = await publishAggregates(structuredClone(doc), {
    ...options, commits: { "demo/codes": "b", "demo/land": "a" }, store: { ...options.store },
  });
  expect(hit).toEqual({ ...first, reused: true });
  expect(options.connect).toHaveBeenCalledOnce();
  const restored = await readAggregates(hit.json, hit.key);
  expect(restored.sources).toHaveLength(2);
  expect(restored.doc.blocks[0]).toMatchObject({ spec: { plot: [{ y: { sum: "viz_sum_price" } }] } });
  const table = restored.doc.data!.prices;
  if (table.type !== "table") throw Error();
  const mainModule = createRequire(import.meta.url).resolve("@duckdb/duckdb-wasm/dist/duckdb-base.wasm");
  const db = await createDuckDB({ base: { mainModule, mainWorker: "" } }, new VoidLogger(), NODE_RUNTIME);
  await db.instantiate();
  db.open({});
  const duck = db.connect();
  try {
    const rows = duck.query(table.query + " ORDER BY region").toArray();
    expect(rows.map(r => [r.region, r.viz_sum_price])).toEqual([["02", 12000000000n], ["03", null], ["O'Brien", -42n]]);
  } finally {
    duck.close();
    db.reset();
  }
}, 30000);

it("invalidates on either commit, document or binding change", async () => {
  const options = setup();
  await publishAggregates(doc, options);
  for (const name of ["demo/land", "demo/codes"] as const) {
    options.commits[name] += "2";
    await publishAggregates(doc, options);
  }
  await publishAggregates({ ...doc, title: "New chart" }, options);
  await publishAggregates(doc, { ...options, namespace: "other" });
  expect(options.saved.size).toBe(5);
});

it("rejects missing, conflicting and moving versions before saving", async () => {
  const options = setup();
  await expect(publishAggregates(doc, { ...options, commits: { "demo/land": "a" } })).rejects.toThrow(/commits/);
  expect(options.arrow).not.toHaveBeenCalled();
  options.sources.mockResolvedValueOnce(await options.sources()).mockResolvedValueOnce([]);
  await expect(publishAggregates(doc, options)).rejects.toThrow(/commits/);
  expect(options.saved.size).toBe(0);
});

it("fails closed on unsupported specs, unsafe integers or corrupt data", async () => {
  const options = setup();
  await expect(publishAggregates({ ...doc, blocks: [] }, options)).rejects.toThrow(/eligible/);
  expect(options.connect).not.toHaveBeenCalled();
  options.arrow.mockResolvedValueOnce(tableToIPC(tableFromArrays({ x: [9007199254740993n] }), { format: "stream" })!);
  await expect(publishAggregates(doc, options)).rejects.toThrow(/Unsafe/);
  expect(options.saved.size).toBe(0);
  const { key, json } = await publishAggregates(doc, options);
  await expect(readAggregates(json, "different")).rejects.toThrow(/Invalid/);
  options.saved.set(key, json.replace("12000000000", "5"));
  await expect(publishAggregates(doc, options)).rejects.toThrow(/Invalid/);
});

it("never writes a catalog with a signed URL or an oversized aggregate", async () => {
  const options = setup();
  const rows = await options.sources();
  rows[0].catalog_url += "?token=private";
  options.sources.mockResolvedValueOnce(rows);
  await expect(publishAggregates(doc, options)).rejects.toThrow(/public catalog/);
  options.arrow.mockResolvedValueOnce(tableToIPC(tableFromArrays({ n: new Int32Array(10001) }), { format: "stream" })!);
  await expect(publishAggregates(doc, options)).rejects.toThrow(/10000/);
  expect(options.saved.size).toBe(0);
});

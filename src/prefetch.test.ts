import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createDuckDB, NODE_RUNTIME, PACKAGE_VERSION, VoidLogger } from "@duckdb/duckdb-wasm/blocking";
import type { AsyncDuckDB } from "@duckdb/duckdb-wasm";
import { afterEach, expect, it, vi } from "vitest";
import { boot } from "./boot.js";
import { closeAll, connect } from "./client.js";
import { duckdbVersion, duckdbWasmVersion, extensionPrefetcher, platform } from "./prefetch.js";

vi.mock("./boot.js", async (original) => ({ ...await original<typeof import("./boot.js")>(), boot: vi.fn() }));

afterEach(async () => {
  await closeAll();
  vi.unstubAllGlobals();
});

it("matches the exact package pin and the engine that resolves extension URLs", async () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  expect(pkg.dependencies["@duckdb/duckdb-wasm"]).toBe(duckdbWasmVersion);
  expect(PACKAGE_VERSION).toBe(duckdbWasmVersion);
  const mainModule = createRequire(import.meta.url).resolve("@duckdb/duckdb-wasm/dist/duckdb-base.wasm");
  const db = await createDuckDB({ base: { mainModule, mainWorker: "" } }, new VoidLogger(), NODE_RUNTIME);
  await db.instantiate();
  db.open({});
  const conn = db.connect();
  try {
    const row = conn.query("SELECT version() AS version, platform FROM pragma_platform()").get(0);
    expect(row?.version).toBe(duckdbVersion);
    expect(row?.platform).toBe(platform);
  } finally {
    conn.close();
    db.reset();
  }
}, 30000);

const url = (name: string) => `https://extensions.duckdb.org/${duckdbVersion}/${platform}/${name}.duckdb_extension.wasm`;

it("reads the bodies of the three legacy extensions and shares two with Iceberg", async () => {
  const arrayBuffer = vi.fn(async () => new ArrayBuffer(0));
  const fetch = vi.fn(async (_url: string, _opts: RequestInit) => ({ ok: true, arrayBuffer }));
  vi.stubGlobal("fetch", fetch);
  const prefetch = extensionPrefetcher();
  prefetch("ducklake");
  expect(fetch.mock.calls.map(([u]) => u)).toEqual(["ducklake", "parquet", "httpfs"].map(url));
  prefetch("iceberg");
  prefetch("ducklake");
  expect(fetch.mock.calls.slice(3).map(([u]) => u)).toEqual(["iceberg", "avro"].map(url));
  await Promise.resolve();
  expect(arrayBuffer).toHaveBeenCalledTimes(5);
  for (const [, opts] of fetch.mock.calls) expect(opts).toEqual({ credentials: "omit" });
});

it("starts at catalog lookup without waiting for boot, and leaves LOAD independent of hints", async () => {
  const query = vi.fn();
  const db = {
    connect: async () => ({ query, close: vi.fn(), useUnsafe: () => new Uint8Array() }),
    terminate: vi.fn(),
  } as unknown as AsyncDuckDB;
  let started!: (value: AsyncDuckDB) => void;
  vi.mocked(boot).mockReturnValueOnce(new Promise(resolve => { started = resolve; }));
  const hints: string[] = [];
  const commit = "01a21528-e027-797d-8275-97ae1edd1729";
  vi.stubGlobal("fetch", async (u: string) => {
    if (u.endsWith("/v1/datasets/demo/places"))
      return Response.json({ qualified_name: "demo/places", catalog_url: "https://data.example/places/rest" });
    if (u.endsWith("datapackage.json"))
      return Response.json({ resources: [{ "fdl:version": "1.0.0", "fdl:commit": commit }] });
    hints.push(u);
    if (u === url("iceberg")) throw Error("offline");
    if (u === url("avro")) return new Response(null, { status: 404 });
    if (u === url("parquet")) return { ok: true, arrayBuffer: async () => { throw Error("truncated"); } };
    return new Promise(() => {});
  });
  const client = connect({ datasets: ["demo/places", "demo/unused"] });
  const sql = "SELECT * FROM places.main.t";
  const result = client.arrow(sql);
  await vi.waitFor(() => expect(hints).toEqual(["iceberg", "avro", "parquet", "httpfs"].map(url)));
  expect(query).not.toHaveBeenCalled();
  started(db);
  await result;
  expect(query).toHaveBeenCalledWith("INSTALL iceberg; LOAD iceberg");
});

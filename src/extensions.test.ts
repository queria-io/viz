import { runInNewContext } from "node:vm";
import type { AsyncDuckDB } from "@duckdb/duckdb-wasm";
import { afterEach, expect, it, vi } from "vitest";
import { createPrefetch, extensionPatch } from "./extensions.js";

afterEach(() => vi.unstubAllGlobals());

function setup(version = "v2.0.0", platform = "wasm_eh") {
  const query = vi.fn(async () => ({ get: () => ({ version, platform }) }));
  const db = { connect: async () => ({ query, close: async () => {} }) } as unknown as AsyncDuckDB;
  const postMessage = vi.fn();
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => new Response("\0asm"));
  vi.stubGlobal("fetch", fetch);
  const load = createPrefetch(db, { postMessage } as unknown as Worker);
  return { load, postMessage, fetch, query };
}

it.each([
  ["ducklake", ["ducklake", "parquet", "httpfs"]],
  ["iceberg", ["iceberg", "parquet", "httpfs", "avro"]],
] as const)("stages only the %s dependencies without credentials", async (catalog, expected) => {
  const { load, fetch, postMessage } = setup();
  await load(catalog);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(
    expected.map(name => `https://extensions.duckdb.org/v2.0.0/wasm_eh/${name}.duckdb_extension.wasm`),
  );
  for (const [, options] of fetch.mock.calls) expect(options.credentials).toBe("omit");
  expect(postMessage).toHaveBeenCalledTimes(expected.length);
});

it("starts all downloads before any finishes and shares them across catalogs", async () => {
  const { load, fetch, postMessage, query } = setup();
  const releases: (() => void)[] = [];
  fetch.mockImplementation(() => new Promise(resolve => releases.push(() => resolve(new Response("\0asm")))));
  const pending = Promise.all([load("ducklake"), load("iceberg")]);
  await vi.waitFor(() => expect(releases).toHaveLength(5));
  releases.forEach(finish => finish());
  await pending;
  await load("ducklake");
  expect(query).toHaveBeenCalledTimes(1);
  expect(postMessage).toHaveBeenCalledTimes(5);
});

it("leaves failed downloads and unexpected builds to DuckDB", async () => {
  for (const [version, platform] of [["dev", "wasm_eh"], ["v2.0.0", "unknown"]]) {
    const { load, fetch } = setup(version, platform);
    await load("iceberg");
    expect(fetch).not.toHaveBeenCalled();
  }
  const { load, fetch, postMessage } = setup();
  fetch.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(new Response("html"))
    .mockResolvedValueOnce(new Response("", { status: 404 }));
  await load("ducklake");
  expect(postMessage).not.toHaveBeenCalled();
});

it.each([true, false])("consumes a staged GET once (blob blocked: %s)", blocked => {
  let receive!: (event: unknown) => void;
  const revoke = vi.fn();
  class XHR {
    url = "";
    open(_method: string, url: string, _async: boolean) { this.url = url; }
    send() {
      if (blocked && this.url === "blob:local") throw new Error("blocked");
      return this.url;
    }
  }
  runInNewContext(extensionPatch, {
    XMLHttpRequest: XHR,
    self: { addEventListener: (_: string, fn: typeof receive) => { receive = fn; } },
    URL: { createObjectURL: () => "blob:local", revokeObjectURL: revoke },
    setTimeout: () => {},
  });
  const url = "https://extensions.duckdb.org/example";
  const stopImmediatePropagation = vi.fn();
  receive({ data: { queriaExtension: { url, blob: new Blob() } }, stopImmediatePropagation });
  expect(stopImmediatePropagation).toHaveBeenCalledOnce();
  const xhr = new XHR();
  xhr.open("GET", url, true);
  expect(xhr.send()).toBe(url);
  xhr.open("GET", url, false);
  expect(xhr.send()).toBe(blocked ? url : "blob:local");
  expect(revoke).toHaveBeenCalledWith("blob:local");
  xhr.open("GET", url, false);
  expect(xhr.send()).toBe(url);
});

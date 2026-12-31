import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import type { AsyncDuckDB } from "@duckdb/duckdb-wasm";
import { authPatch, isSpatialMissing, loadCatalog, loadSpatial, needsSpatial } from "./boot.js";

type Listener = (event: { data: unknown; stopImmediatePropagation: () => void }) => void;

/** Run the patch the way the worker does: in its own globals, with only message events and XHR. */
const runPatch = () => {
  const listeners: Listener[] = [];
  class FakeXHR {
    headers: Record<string, string> = {};
    open(_method: string, _url: string) {}
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }
  }
  runInNewContext(authPatch, { self: { addEventListener: (_: string, fn: Listener) => listeners.push(fn) }, XMLHttpRequest: FakeXHR, URL });
  const post = (data: unknown): boolean => {
    let stopped = false;
    listeners.forEach((fn) => fn({ data, stopImmediatePropagation: () => (stopped = true) }));
    return stopped;
  };
  const open = (url: string): Record<string, string> => {
    const xhr = new FakeXHR();
    xhr.open("GET", url);
    return xhr.headers;
  };
  return { post, open };
};

describe("authPatch", () => {
  it("sends nothing before it gets a token", () => {
    expect(runPatch().open("https://data.queria.io/x")).toEqual({});
  });
  it("sends the token only under the given roots", () => {
    const { post, open } = runPatch();
    post({ queriaAuth: { token: "qd_t", roots: ["https://data.queria.io/d/a/"] } });
    expect(open("https://data.queria.io/d/a/rest/v1/config")).toEqual({ Authorization: "Bearer qd_t" });
    expect(open("https://data.queria.io/d/b/x.parquet")).toEqual({});
    expect(open("https://data.queria.io/d/a/../b/x.parquet")).toEqual({});
    expect(open("https://data.queria.io/d/a/%2e%2e/b/x.parquet")).toEqual({});
    expect(open("https://data.queria.io.example.com/x")).toEqual({});
    expect(open("https://extensions.duckdb.org/x.wasm")).toEqual({});
  });
  it("keeps its messages from DuckDB and stops on a null token", () => {
    const { post, open } = runPatch();
    expect(post({ queriaAuth: { token: "qd_t", roots: ["https://data.queria.io/d/a/"] } })).toBe(true);
    expect(post({ type: "duckdb" })).toBe(false);
    post({ queriaAuth: { token: null, roots: [] } });
    expect(open("https://data.queria.io/x")).toEqual({});
  });
});

describe("spatial", () => {
  it("sets the axis order for every connection when it loads the extension", async () => {
    const queries: string[] = [];
    const conn = { query: async (sql: string) => void queries.push(sql), close: async () => undefined };
    await loadSpatial({ connect: async () => conn } as unknown as AsyncDuckDB);
    expect(queries).toEqual(["INSTALL spatial; LOAD spatial; SET GLOBAL geometry_always_xy = false"]);
  });
  it("finds ST_ calls", () => {
    expect(needsSpatial("select st_area(geom) from t")).toBe(true);
    expect(needsSpatial("select first_name from t")).toBe(false);
    expect(needsSpatial("select 'ST_Area(' as s -- ST_X(\nfrom t")).toBe(false);
  });
  it("recognizes the missing-extension errors", () => {
    expect(isSpatialMissing("Function st_point is not in the catalog, but it exists in the spatial extension")).toBe(true);
    expect(isSpatialMissing("Type with name GEOMETRY does not exist")).toBe(true);
    expect(isSpatialMissing("Scalar Function with name st_area does not exist!")).toBe(true);
    expect(isSpatialMissing("Table t does not exist")).toBe(false);
    expect(isSpatialMissing("Table with name st_stations does not exist!")).toBe(false);
    expect(isSpatialMissing("Referenced column geometry does not exist")).toBe(false);
  });
});

it("loads each catalog extension only on demand, sharing concurrent calls", async () => {
  const queries: string[] = [];
  const conn = { query: async (sql: string) => queries.push(sql), close: async () => undefined };
  const db = { connect: async () => conn } as unknown as AsyncDuckDB;
  await Promise.all([loadCatalog(db, "iceberg"), loadCatalog(db, "iceberg")]);
  expect(queries).toEqual(["INSTALL iceberg; LOAD iceberg"]);
  await loadCatalog(db, "ducklake");
  await loadCatalog(db, "iceberg");
  expect(queries).toEqual(["INSTALL iceberg; LOAD iceberg", "INSTALL ducklake; LOAD ducklake"]);
});

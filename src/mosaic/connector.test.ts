import { describe, expect, it } from "vitest";
import type { Connector } from "@uwdata/mosaic-core";
import { hasMerged, NoAnswerError, recordingConnector, replayConnector, sameVersions, versionsOf } from "./connector.js";

const ask = (c: Connector, type: string, sql: string) => (c.query as (r: { type: string; sql: string }) => Promise<unknown>)({ type, sql });

it("records answers and replays them without the database", async () => {
  const live = { query: async ({ type }: { type: string }) => (type === "exec" ? undefined : new Uint8Array([1, 2, 3])) } as unknown as Connector;
  const rec = recordingConnector(live);
  await ask(rec, "exec", "CREATE TABLE t AS SELECT 1");
  await ask(rec, "arrow", "SELECT * FROM t");
  expect(Object.keys(rec.answers)).toEqual(["SELECT * FROM t"]);
  const replay = replayConnector(rec.answers);
  expect(await ask(replay, "exec", "CREATE TABLE t AS SELECT 1")).toBeUndefined();
  expect(await ask(replay, "arrow", "SELECT * FROM t")).toEqual(new Uint8Array([1, 2, 3]));
  await expect(ask(replay, "arrow", "SELECT 2")).rejects.toBeInstanceOf(NoAnswerError);
});

it("runs the statements on the fallback before the first query it misses", async () => {
  const seen: string[] = [];
  const fallback = { query: async ({ sql }: { sql: string }) => (seen.push(sql), new Uint8Array([9])) } as unknown as Connector;
  const replay = replayConnector({}, { fallback });
  await ask(replay, "exec", "CREATE TABLE t AS SELECT 1");
  expect(seen).toEqual([]);
  await ask(replay, "arrow", "SELECT * FROM t");
  await ask(replay, "exec", "CREATE TABLE u AS SELECT 2");
  expect(seen).toEqual(["CREATE TABLE t AS SELECT 1", "SELECT * FROM t", "CREATE TABLE u AS SELECT 2"]);
});

it("tells which queries are answered without starting the fallback", async () => {
  const fallback = { query: async () => new Uint8Array([9]) } as unknown as Connector;
  const replay = replayConnector({ "SELECT 1": "AQ==" }, { fallback });
  expect(replay.has("SELECT 1")).toBe(true);
  expect(replay.has("SELECT 2")).toBe(false);
  await ask(replay, "arrow", "SELECT 3");
  expect(replay.has("SELECT 2")).toBe(true);
  expect(replayConnector({}).has("SELECT 2")).toBe(false);
});

describe("versions", () => {
  it("records versions from both catalog formats and skips floating URLs", () => {
    const root = "https://data.queria.io/datasets/queria/cities/rest";
    const commit = "01a2c026-a2aa-77aa-b273-aba3be7f59da";
    expect(versionsOf([
      { qualified_name: "queria/cities", catalog_url: root, versioned_catalog_url: `${root}/${commit}` },
      { qualified_name: "queria/other", catalog_url: `${root}/${commit}/` },
      { qualified_name: "queria/latest", catalog_url: root },
      { qualified_name: "queria/legacy", catalog_url: "https://example.org/metadata.db?v=1" },
    ])).toEqual({ "queria/cities": commit, "queria/other": commit, "queria/legacy": "1" });
  });
  it("reads each dataset's version and tells whether the record is of the same versions", () => {
    const now = versionsOf([
      { qualified_name: "queria/a", catalog_url: "https://x/a/rest", versioned_catalog_url: "https://x/a/rest/v2" },
      { qualified_name: "queria/b", catalog_url: "https://x/b/rest" },
    ]);
    expect(now).toEqual({ "queria/a": "v2" });
    expect(sameVersions({ "queria/a": "v2" }, now)).toBe(true);
    expect(sameVersions({ "queria/a": "v1" }, now)).toBe(false);
    expect(sameVersions({ "queria/c": "v1" }, now)).toBe(false);
  });
});

it("tells the answers of merged queries", () => {
  expect(hasMerged({ 'SELECT "a" AS "col0", "b" AS "col1" FROM "t"': "AQ==" })).toBe(true);
  expect(hasMerged({ 'SELECT "a", "b" FROM "t"': "AQ==" })).toBe(false);
});

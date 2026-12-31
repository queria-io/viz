import { afterEach, expect, it, vi } from "vitest";
import { prepare } from "./client.js";
import { outsideDataPathSql } from "./legacy.js";

afterEach(() => vi.unstubAllGlobals());

it("pins DuckLake catalogs and limits authorization to same-origin dependencies", async () => {
  const id = "01a21528-e027-797d-8275-97ae1edd1729";
  const root = "https://example.org/a/";
  const local = "https://example.org/b/";
  const remote = "https://example.org.other.test/c/";
  const dependencies = { b: { url: local, version: id }, c: { url: remote, version: id } };
  const metadata: string[] = [];
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("expired.json")) return new Response(null, { status: 404 });
    if (url.endsWith("tables.json")) return Response.json(url.startsWith(root) ? { dependencies } : {});
    if (url.endsWith("metadata.db")) metadata.push(url);
    return Response.json({ fdl: "0.1", id });
  });
  vi.stubGlobal("fetch", request);
  const catalog = root + "metadata.db";
  const plan = await prepare("a", { qualified_name: "queria/a", catalog_url: catalog, versioned_catalog_url: catalog + "?v=" + id }, "test");
  expect(plan.extension).toBe("ducklake");
  expect(plan.roots.sort()).toEqual([root, local]);
  expect(metadata.sort()).toEqual([root, local, remote].map((r) => r + "versions/" + id + "/metadata.db").sort());
  for (const [url, init] of request.mock.calls) {
    expect(new Headers(init?.headers).get("authorization"), url).toBe(url.startsWith(remote) ? null : "Bearer test");
  }
});

it("checks paths for both data and delete files before allowing a query", () => {
  const sql = outsideDataPathSql("e_stat");
  expect(sql).toContain('"__ducklake_metadata_e_stat".ducklake_data_file');
  expect(sql).toContain('"__ducklake_metadata_e_stat".ducklake_delete_file');
  expect(sql).toContain("NOT path_is_relative");
  expect(sql).toContain("'%/../%'");
});

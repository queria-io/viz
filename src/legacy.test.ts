import { afterEach, expect, it, vi } from "vitest";
import { prepare } from "./client.js";
import { outsideDataPathSql } from "./legacy.js";

afterEach(() => vi.unstubAllGlobals());

const id = "01a21528-e027-797d-8275-97ae1edd1729";

it("pins DuckLake catalogs and limits authorization to same-origin dependencies", async () => {
  const root = "https://example.org/a/";
  const local = "https://example.org/b/";
  const remote = "https://example.org.other.test/c/";
  const dependencies = { b: { url: local, version: id }, c: { url: remote, version: id } };
  const metadata: string[] = [];
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("expired.json")) return new Response(null, { status: 404 });
    if (url.endsWith("tables.json"))
      return Response.json(
        url.startsWith(root)
          ? { tables: {}, views: { "main.combined": { sql: "SELECT * FROM b.main.t JOIN c.main.t USING (id)" } }, dependencies }
          : {},
      );
    if (url.endsWith("metadata.db")) metadata.push(url);
    return Response.json({ fdl: "0.1", id });
  });
  vi.stubGlobal("fetch", request);
  const catalog = root + "metadata.db";
  const plan = await prepare(
    "a",
    { qualified_name: "queria/a", catalog_url: catalog, versioned_catalog_url: catalog + "?v=" + id },
    "test",
  );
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

const root = "https://example.org/source/";
const row = { qualified_name: "queria/source", catalog_url: root + "metadata.db?v=" + id };
const tables = { "main.t": { files: [], columns: [] } };
const views = { "main.v": { sql: "select * from b.main.t" } };
const dependency = { url: "https://example.org/b/", version: id };

function serve(index: object, options: { expired?: boolean; badHash?: boolean; child?: object } = {}) {
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    requests.push(url);
    if (url.endsWith("expired.json")) return options.expired ? Response.json({}) : new Response(null, { status: 404 });
    if (url.endsWith("tables.json")) return Response.json(url.startsWith(root) ? index : (options.child ?? { tables }));
    if (url.endsWith("metadata.db")) return new Response(new Uint8Array([1, 2, 3]));
    const version = url.endsWith("/version.json") ? url.split("/").at(-2) : id;
    return Response.json({ fdl: "0.1", id: version, ...(options.badHash && { metadata: { sha256: "wrong" } }) });
  });
  return requests;
}

it.each([{ tables }, { tables, views: {} }])("does not open build-only dependencies for %j", async (index) => {
  const requests = serve({ ...index, dependencies: { b: dependency } });
  const plan = await prepare("source", row, "test");
  expect(plan.roots).toEqual([root]);
  expect(requests.every((url) => url.startsWith(root))).toBe(true);
  expect(requests.filter((url) => url.endsWith("metadata.db"))).toEqual([root + "versions/" + id + "/metadata.db"]);
});

it.each([{}, { tables: null }, { tables, views: null }, { tables, views: [] }])(
  "keeps declared dependencies when it cannot confirm the index shape %j",
  async (index) => {
    serve({ ...index, dependencies: { b: dependency } });
    expect((await prepare("source", row, null)).roots).toEqual([dependency.url, root]);
  },
);

it("stops at a materialized child of a view and never opens its build inputs", async () => {
  const requests = serve(
    { tables, views, dependencies: { b: dependency } },
    {
      child: { tables, dependencies: { source: { url: root, version: "01a21528-e027-797d-8275-97ae1edd1730" } } },
    },
  );
  expect((await prepare("source", row, "test")).roots).toEqual([dependency.url, root]);
  expect(requests.some((url) => url.includes("1730"))).toBe(false);
});

it("does not suppress a genuine version conflict between views", async () => {
  const other = "01a21528-e027-797d-8275-97ae1edd1730";
  serve(
    { tables, views, dependencies: { b: dependency } },
    {
      child: {
        tables,
        views: { "main.v": { sql: "select * from source.main.t" } },
        dependencies: { source: { url: root, version: other } },
      },
    },
  );
  await expect(prepare("source", row, null)).rejects.toThrow("source is both");
});

it("still checks the version and metadata digest before attaching a materialized catalog", async () => {
  const index = { tables, dependencies: { b: dependency } };
  const expired = serve(index, { expired: true });
  await expect(prepare("source", row, null)).rejects.toThrow("past retention");
  expect(expired.some((url) => url.endsWith("metadata.db"))).toBe(false);
  serve(index, { badHash: true });
  await expect(prepare("source", row, null)).rejects.toThrow("sha256");
});

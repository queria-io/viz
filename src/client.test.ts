import type { AsyncDuckDB } from "@duckdb/duckdb-wasm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { aliases, connect, catalogOf, hints, lookup, parseDatasets, prepare, shareLink, sharePayload } from "./client.js";

describe("aliases", () => {
  it("uses the last part of each name as the alias", () => {
    expect([...aliases(["queria/e_stat", "queria/jma"])]).toEqual([
      ["e_stat", "queria/e_stat"],
      ["jma", "queria/jma"],
    ]);
  });
  it("takes explicit aliases", () => {
    expect([...aliases({ a: "alice/e_stat", b: "bob/e_stat" })]).toEqual([
      ["a", "alice/e_stat"],
      ["b", "bob/e_stat"],
    ]);
  });
  it("rejects short names", () => expect(() => aliases(["e_stat"])).toThrow("fully qualified"));
  it("rejects two datasets with one alias", () => expect(() => aliases(["alice/e_stat", "bob/e_stat"])).toThrow("share an alias"));
});

describe("parseDatasets", () => {
  it("reads names and alias=name pairs", () => {
    expect(parseDatasets(" queria/e_stat, a=alice/x ")).toEqual({ e_stat: "queria/e_stat", a: "alice/x" });
  });
  it("rejects two datasets with one alias", () =>
    expect(() => parseDatasets("alice/e_stat bob/e_stat")).toThrow("share an alias"));
});

describe("catalogOf", () => {
  it("reads the root and the version", () => {
    expect(catalogOf("https://data.queria.io/d/k/rest")).toEqual({ root: "https://data.queria.io/d/k/" });
    expect(catalogOf("https://data.queria.io/d/k/rest/c1")).toEqual({ root: "https://data.queria.io/d/k/", version: "c1" });
  });
  it("rejects other URLs in the REST parser", () =>
    expect(() => catalogOf("https://data.queria.io/d/k/metadata.db?v=1")).toThrow("not the catalog of a dataset published with FDL v2"));
});

describe("prepare", () => {
  afterEach(() => vi.unstubAllGlobals());
  const commit = "01a21528-e027-797d-8275-97ae1edd1729";
  const root = "https://data.queria.io/datasets/queria/a/";
  const row = { qualified_name: "queria/a", catalog_url: `${root}rest`, versioned_catalog_url: `${root}rest/${commit}` };
  const newer = "01a21528-e027-797d-8275-97ae1edd1730";
  const serve = (listed: object) => {
    const resources = [
      { "fdl:version": "1.0.1", "fdl:commit": newer },
      { "fdl:version": "1.0.0", "fdl:commit": commit, ...listed },
    ];
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ resources }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  const sqlOf = async (plan: Awaited<ReturnType<typeof prepare>>) => {
    const query = vi.fn();
    await plan.attach({ connect: async () => ({query, close: vi.fn()}) } as unknown as AsyncDuckDB);
    return query.mock.calls[0][0];
  };
  it("attaches the version the API named, and sends the token", async () => {
    const fetch = serve({});
    const plan = await prepare("b", row, "qd_t");
    expect(plan).toMatchObject({ extension: "iceberg", roots: [root] });
    expect(await sqlOf(plan)).toBe(
      `ATTACH 'b' AS "b" (TYPE iceberg, ENDPOINT '${root}rest/${commit}', AUTHORIZATION_TYPE 'none', ACCESS_DELEGATION_MODE 'none')`,
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe(root + "datapackage.json");
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization")).toBe("Bearer qd_t");
  });
  it("pins the latest live release when the API gives an unversioned catalog", async () => {
    serve({});
    const url = "https://data.queria.io/owner's/a/rest/";
    const sql = await sqlOf(await prepare("a", { qualified_name: "queria/a", catalog_url: url }, null));
    expect(sql).toContain(`ENDPOINT 'https://data.queria.io/owner''s/a/rest/${newer}'`);
  });
  it("rejects a mismatched versioned root before sending any credentials", async () => {
    const fetch = serve({});
    await expect(prepare("a", { ...row, versioned_catalog_url: "https://other.test/a/rest/" + commit }, "test"))
      .rejects.toThrow("another dataset");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("tells why an expired version cannot be read", async () => {
    serve({ "fdl:expired": "2026-12-25" });
    await expect(prepare("a", row, null)).rejects.toThrow("expired");
  });
  it("tells why a withdrawn version cannot be read", async () => {
    serve({ "fdl:withdrawn": "wrong unit" });
    await expect(prepare("a", row, null)).rejects.toThrow("wrong unit");
  });
});

describe("lookup", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("reads the row by qualified name and ignores unknown fields", async () => {
    const fetch = vi.fn(async () => Response.json({ qualified_name: "queria/e_stat", catalog_url: "u", extra: 1 }));
    vi.stubGlobal("fetch", fetch);
    expect((await lookup("https://api", "queria/e_stat")).catalog_url).toBe("u");
    expect(fetch).toHaveBeenCalledWith("https://api/v1/datasets/queria/e_stat", undefined);
  });
  it("sends the token as Bearer", async () => {
    const fetch = vi.fn(async () => Response.json({ qualified_name: "x/y", catalog_url: "u" }));
    vi.stubGlobal("fetch", fetch);
    await lookup("https://api", "x/y", "qd_t");
    expect(fetch).toHaveBeenCalledWith("https://api/v1/datasets/x/y", { headers: { Authorization: "Bearer qd_t" } });
  });
  it("rejects a response without a catalog URL", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ dataset: { qualified_name: "x/y" } }));
    await expect(lookup("https://api", "x/y")).rejects.toThrow("no catalog_url");
  });
  it("reports a missing dataset", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    await expect(lookup("https://api", "x/y")).rejects.toThrow("x/y was not found");
  });
});

describe("sources", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("asks a token function for each lookup", async () => {
    const fetch = vi.fn(async (url: string) => Response.json({ qualified_name: url.split("/v1/datasets/")[1], catalog_url: "u" }));
    vi.stubGlobal("fetch", fetch);
    const token = vi.fn(async () => "qd_fresh");
    await connect({ datasets: ["x/a", "x/b"], apiUrl: "https://api", token }).sources();
    expect(token).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith("https://api/v1/datasets/x/a", { headers: { Authorization: "Bearer qd_fresh" } });
  });
  it("returns every declared dataset without SQL, and only the referenced ones with SQL", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      Response.json({ qualified_name: url.split("/v1/datasets/")[1], catalog_url: "u" }),
    );
    const conn = connect({ datasets: ["queria/e_stat", "queria/jma"], apiUrl: "https://api" });
    expect((await conn.sources()).map((d) => d.qualified_name)).toEqual(["queria/e_stat", "queria/jma"]);
    expect((await conn.sources("SELECT * FROM jma.main.t")).map((d) => d.qualified_name)).toEqual(["queria/jma"]);
  });
});

describe("hints", () => {
  const e_stat = { qualified_name: "queria/e_stat", page_url: "https://queria.io/datasets/queria/e_stat", catalog_url: "u" };
  it("points to the dataset pages when a table is missing", () => {
    expect(hints("Catalog Error: Table with name x does not exist!", [e_stat], [])).toEqual([
      "Tables of queria/e_stat: https://queria.io/datasets/queria/e_stat",
    ]);
  });
  it("asks to declare names that look like datasets", () => {
    expect(hints("Binder Error: x", [], ["jma"])).toEqual(["If jma is a dataset, declare it in connect({ datasets })"]);
  });
  it("names the host of a file DuckDB could not load", () => {
    expect(hints("IO Error: Failed to load 'https://data.queria.io/x.parquet'", [], [])).toEqual([
      "Could not reach https://data.queria.io. If the page has a Content Security Policy, allow https://data.queria.io in connect-src",
    ]);
  });
  it("adds nothing to other errors", () => expect(hints("Parser Error: syntax error", [e_stat], [])).toEqual([]));
});

const inflate = async (hash: string): Promise<unknown> => {
  const bytes = Uint8Array.from(atob(hash.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  return JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text());
};

describe("shareLink", () => {
  const datasets = [{ alias: "e_stat", qualifiedName: "queria/e_stat" }];
  it("opens the SQL and its datasets on queria.io/s", async () => {
    const url = new URL(await shareLink(sharePayload("SELECT 1 FROM e_stat.a.b", datasets)));
    expect(url.origin + url.pathname).toBe("https://queria.io/s");
    expect(await inflate(url.hash.slice(1))).toEqual({
      version: 1,
      title: "Queria",
      view: "report",
      data: "latest",
      params: [],
      datasets,
      blocks: [{ id: "b1", type: "query", sql: "SELECT 1 FROM e_stat.a.b" }],
    });
  });
});

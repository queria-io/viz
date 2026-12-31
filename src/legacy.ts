// Remove this module and the fdl-legacy alias when the API lists zero metadata.db datasets.
import type { AsyncDuckDB } from "@duckdb/duckdb-wasm";
import { httpStore, type Store } from "fdl-legacy";
import { attachSql, planAttach } from "fdl-legacy/duckdb";
import { fetchFrom } from "./fetch.js";
import { lit } from "./sql.js";
import type { Dataset } from "./client.js";

/** The dataset's root, the folder that holds its metadata: .../metadata.db?v=... → .../ */
export const rootOf = (catalogUrl: string): string => {
  return new URL(".", catalogUrl).href;
};

/** The version a catalog URL names (`?v=`), if any */
const versionOf = (catalogUrl: string): string | undefined => new URL(catalogUrl).searchParams.get("v") ?? undefined;

/**
 * The last attach started on each DuckDB. Two datasets read in one query can read the same dataset in
 * their views, so attaches run one after another: otherwise both find it missing and the second ATTACH fails.
 */
const attaching = new WeakMap<AsyncDuckDB, Promise<unknown>>();

/** The version each name was attached at by `attach`, on each DuckDB. SQL cannot tell two versions under one name apart. */
const attachedAt = new WeakMap<AsyncDuckDB, Map<string, string>>();

/** Hex sha256 of the bytes, or null where the page has no crypto.subtle (a plain http page) */
const sha256Of = async (bytes: ArrayBuffer): Promise<string | null> => {
  if (!globalThis.crypto?.subtle) return null;
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
};

/**
 * Counts the files an attached DuckLake names outside its data path: an absolute path, or one that climbs
 * out with `..`. Such a metadata could make DuckDB read another dataset's files with this page's token.
 */
export const outsideDataPathSql = (name: string): string => {
  const meta = `"__ducklake_metadata_${name.replaceAll('"', '""')}"`;
  return (
    `SELECT count(*) AS n FROM (SELECT path, path_is_relative FROM ${meta}.ducklake_data_file ` +
    `UNION ALL SELECT path, path_is_relative FROM ${meta}.ducklake_delete_file) ` +
    `WHERE NOT path_is_relative OR path LIKE '../%' OR path LIKE '%/../%'`
  );
};

const isMap = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * FDL's tables.json lists every live view and omits "views" when there are none.
 * Some writers also list build and test inputs as dependencies. Hide those only
 * from planAttach, before it resolves versions or sends requests to other roots.
 * Leave unknown layouts and all catalogs with views to the normal reader.
 */
const forAttachment = (store: Store): Store => ({
  ...store,
  async text(key) {
    const text = await store.text(key);
    if (!key.endsWith("/tables.json") || !text?.includes('"dependencies"')) return text;
    const index: unknown = JSON.parse(text);
    if (!isMap(index) || !isMap(index.tables) || !isMap(index.dependencies)) return text;
    if (index.views !== undefined && (!isMap(index.views) || Object.keys(index.views).length)) return text;
    // The pinned planner reads only dependencies from this index. Avoid
    // serializing and parsing the (potentially large) file list a second time.
    return '{"tables":{}}';
  },
});

/** A dataset ready to attach: each entry of its plan with the bytes of its catalog. */
type Prepared = { a: Awaited<ReturnType<typeof planAttach>>[number]; bytes: Uint8Array }[];

/**
 * Read what attaching a dataset needs, without DuckDB: the plan (the dataset, and before it the datasets its
 * views read, at the versions its tables.json pins; fdl-legacy/duckdb) and every catalog in it. Each
 * catalog is fetched in a single GET: letting DuckDB read it by range costs hundreds of 16 KiB round trips for
 * large catalogs. Data files are still read by range. The token goes only to the dataset's own origin.
 * This needs no DuckDB, so it runs while DuckDB starts, for every dataset side by side.
 */
export const prepareLegacy = async (alias: string, d: Dataset, token: string | null) => {
  const root = rootOf(d.catalog_url);
  const origin = new URL(root).origin;
  const auth = (url: string): Record<string, string> =>
    token !== null && new URL(url).origin === origin ? { Authorization: `Bearer ${token}` } : {};
  const version = versionOf(d.versioned_catalog_url ?? d.catalog_url);
  const plan = await planAttach((url) => forAttachment(httpStore(url, { headers: auth(url) })), {
    [alias]: { url: root, ...(version !== undefined && { version }) },
  });
  const prepared = await Promise.all(
    plan.map(async (a) => {
      const res = await fetchFrom(a.metadata, { headers: auth(a.metadata) });
      if (!res.ok) throw new Error(`${a.metadata}: ${res.status}`);
      const buffer = await res.arrayBuffer();
      const sha256 = a.sha256 === undefined ? null : await sha256Of(buffer);
      if (sha256 !== null && sha256 !== a.sha256) throw new Error(`${a.metadata}: sha256 is not the one its version.json records`);
      return { a, bytes: new Uint8Array(buffer) };
    }),
  );
  const roots = plan.map((a) => new URL(a.url)).filter((url) => url.origin === origin).map((url) => url.href);
  return { extension: "ducklake" as const, roots, attach: (db: AsyncDuckDB) => attach(db, alias, prepared) };
};

/** Attach a prepared dataset, and before it the datasets its views read, skipping the ones already attached. */
const attach = async (db: AsyncDuckDB, alias: string, prepared: Prepared): Promise<void> => {
  const run = async (): Promise<void> => {
    const conn = await db.connect();
    const versions = attachedAt.get(db) ?? new Map<string, string>();
    attachedAt.set(db, versions);
    try {
      for (const { a, bytes } of prepared) {
        const found = await conn.query(`SELECT 1 FROM duckdb_databases() WHERE database_name = ${lit(a.name)}`);
        if (found.numRows > 0) {
          const held = versions.get(a.name);
          if (held !== undefined && held !== a.version)
            throw new Error(`${a.name} is attached at ${held}, and ${alias} reads it at ${a.version}`);
          continue;
        }
        // One file per name: one dataset can be attached under two names, and DuckDB refuses to attach one path twice.
        const file = `${a.name}.duckdb`;
        await db.registerFileBuffer(file, bytes);
        await conn.query(attachSql({ ...a, metadata: file }));
        // Checked before any query reads its data
        const outside = Number((await conn.query(outsideDataPathSql(a.name))).toArray()[0]?.n ?? 0);
        if (outside > 0) {
          await conn.query(`DETACH "${a.name.replaceAll(`"`, `""`)}"`);
          throw new Error(`${a.name}: its metadata names ${outside} files outside its data path`);
        }
        versions.set(a.name, a.version);
      }
    } finally {
      await conn.close();
    }
  };
  const done = (attaching.get(db) ?? Promise.resolve()).then(run);
  attaching.set(db, done.catch(() => undefined));
  await done;
};

import type { AsyncDuckDB, AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import { boot, setAuth, withSpatial } from "./boot.js";
import { datasetsIn, lit } from "./sql.js";
import { fetchFrom, loadFailureHint } from "./fetch.js";
import { httpStore } from "@queria-io/fdl";
import { attachSql, planAttach } from "@queria-io/fdl/duckdb";

/** A license of a dataset, as returned by the Queria API. */
export type License = { id?: string; title?: string; url?: string };

/** The part of a dataset row from the Queria API that the package uses. */
export type Dataset = {
  qualified_name: string;
  title?: string;
  page_url?: string;
  licenses?: License[];
  catalog_url: string;
  versioned_catalog_url?: string;
};

/** Datasets to read, by fully qualified name. An array uses each name's last part as the SQL alias. */
export type Declared = readonly string[] | Readonly<Record<string, string>>;

export type ConnectOptions = {
  datasets: Declared;
  /** Base URL of the Queria API. */
  apiUrl?: string;
  /** Base URL of a copy of the DuckDB WASM bundles. By default, and when the copy cannot be loaded, they come from jsDelivr. */
  wasmUrl?: string;
  /**
   * A data token (qd_...) for datasets that are not public, or a function that returns one. A function is
   * called before each request, so it can return a fresh token. The token is sent to the API and to the
   * hosts of the declared datasets. DuckDB is shared by the page, so use one token per page.
   */
  token?: string | (() => string | Promise<string>);
};

export type TableConnection = Pick<Connection, "arrow"> & {
  /** Insert a recorded Arrow IPC stream into a private document schema. */
  loadTable: (name: string, ipc: Uint8Array, options: { schema: string }) => Promise<void>;
  releaseSchema?: (schema: string) => Promise<void>;
};

export type Connection = {
  /** Run SQL and return rows as plain objects. Datasets the SQL references are attached on first use. */
  sql: <T = Record<string, unknown>>(sql: string) => Promise<T[]>;
  /**
   * Run SQL and return the result as Arrow IPC stream bytes, with its column types kept (also for no rows). With
   * `schema`, tables the SQL creates without a schema go to that schema of the in-memory database, which is created
   * when missing, and names without a schema are looked up there first: pages with several documents keep their
   * tables apart. This is what Mosaic's Connector returns.
   */
  arrow: (sql: string, options?: { schema?: string }) => Promise<Uint8Array>;
  /**
   * The declared datasets the SQL references, for showing their sources and licenses.
   * Without SQL (rows computed elsewhere), every declared dataset.
   */
  sources: (sql?: string) => Promise<Dataset[]>;
  /**
   * A queria.io link that opens the SQL with the datasets it reads, so readers can rerun and change it. No login is
   * needed to open it.
   */
  shareUrl: (sql: string) => Promise<string>;
};

const API = "https://api.queria.io";

const ALIAS = /^[a-z_][a-z0-9_]*$/;
const QUALIFIED = /^[a-z0-9_-]+\/[a-z_][a-z0-9_]*$/i;

/** Map each SQL alias to a fully qualified name, rejecting names the package cannot use. */
export const aliases = (declared: Declared): Map<string, string> => {
  const pairs: [string, string][] = Array.isArray(declared)
    ? declared.map((q: string) => [q.split("/")[1] ?? "", q])
    : Object.entries(declared);
  pairs.forEach(([alias, q]) => {
    if (!QUALIFIED.test(q)) throw new Error(`"${q}" is not a fully qualified dataset name such as "queria/e_stat"`);
    if (!ALIAS.test(alias)) throw new Error(`"${alias}" cannot be used as an SQL alias`);
  });
  const map = new Map(pairs);
  if (map.size !== pairs.length) throw new Error("Two datasets share an alias. Declare them as { alias: name }");
  return map;
};

/** Look up a dataset row. The API returns the catalog URL; the package never builds it. */
export const lookup = async (api: string, qualified: string, token: string | null = null): Promise<Dataset> => {
  const res = await fetchFrom(`${api}/v1/datasets/${qualified}`, bearer(token));
  if (res.status === 404) throw new Error(`Dataset ${qualified} was not found`);
  if (!res.ok) throw new Error(`${api}/v1/datasets/${qualified}: ${res.status}`);
  const d = (await res.json()) as Partial<Dataset> | null;
  if (typeof d?.catalog_url !== "string" || typeof d.qualified_name !== "string")
    throw new Error(`${api}/v1/datasets/${qualified}: the response has no catalog_url or qualified_name`);
  return d as Dataset;
};

const bearer = (token: string | null): RequestInit | undefined =>
  token === null ? undefined : { headers: { Authorization: `Bearer ${token}` } };

/** The dataset's root, the folder that holds its metadata: .../metadata.db?v=... → .../ */
export const rootOf = (catalogUrl: string): string => {
  const url = catalogUrl.replace(/\?.*$/, "");
  return url.slice(0, url.lastIndexOf("/") + 1);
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

/** A dataset ready to attach: each entry of its plan with the bytes of its catalog. */
type Prepared = { a: Awaited<ReturnType<typeof planAttach>>[number]; bytes: Uint8Array }[];

/**
 * Read what attaching a dataset needs, without DuckDB: the plan (the dataset, and before it the datasets its
 * views read, at the versions its tables.json pins; @queria-io/fdl/duckdb) and every catalog in it. Each
 * catalog is fetched in a single GET: letting DuckDB read it by range costs hundreds of 16 KiB round trips for
 * large catalogs. Data files are still read by range. The token goes only to the dataset's own host.
 * This needs no DuckDB, so it runs while DuckDB starts, for every dataset side by side.
 */
const prepare = async (alias: string, d: Dataset, token: string | null): Promise<Prepared> => {
  const root = rootOf(d.catalog_url);
  const host = new URL(root).origin;
  const auth = (url: string): Record<string, string> =>
    token !== null && new URL(url).origin === host ? { Authorization: `Bearer ${token}` } : {};
  const version = versionOf(d.versioned_catalog_url ?? d.catalog_url);
  const plan = await planAttach((url) => httpStore(url, { headers: auth(url) }), {
    [alias]: { url: root, ...(version !== undefined && { version }) },
  });
  return Promise.all(
    plan.map(async (a) => {
      const res = await fetchFrom(a.metadata, { headers: auth(a.metadata) });
      if (!res.ok) throw new Error(`${a.metadata}: ${res.status}`);
      const buffer = await res.arrayBuffer();
      const sha256 = a.sha256 === undefined ? null : await sha256Of(buffer);
      if (sha256 !== null && sha256 !== a.sha256) throw new Error(`${a.metadata}: sha256 is not the one its version.json records`);
      return { a, bytes: new Uint8Array(buffer) };
    }),
  );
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

const SCHEMA = /^[a-z_][a-z0-9_]*$/;

/** Create the schema of the in-memory database if missing and make it the connection's default. */
export const useSchemaSql = (schema: string): string => {
  if (!SCHEMA.test(schema)) throw new Error(`"${schema}" cannot be used as a schema name`);
  return `CREATE SCHEMA IF NOT EXISTS memory.${schema}; USE memory.${schema}`;
};

/**
 * The result as Arrow IPC bytes, straight from DuckDB. AsyncDuckDBConnection.query would decode them into a table
 * that has to be encoded again.
 */
const arrowIpc = (conn: AsyncDuckDBConnection, sql: string): Promise<Uint8Array> =>
  conn.useUnsafe((bindings, id) => bindings.runQuery(id, sql));

/**
 * What to try after an SQL error: declare a dataset the SQL seems to read, allow a host the page blocked,
 * or look up the table names on the pages of the datasets it reads.
 */
export const hints = (message: string, used: readonly Dataset[], undeclared: readonly string[]): string[] => [
  ...(undeclared.length ? [`If ${undeclared.join(", ")} is a dataset, declare it in connect({ datasets })`] : []),
  ...[loadFailureHint(message)].filter((h): h is string => h !== null),
  ...(/Catalog Error: (Table|Schema) with name/i.test(message)
    ? used.flatMap((d) => (d.page_url ? [`Tables of ${d.qualified_name}: ${d.page_url}`] : []))
    : []),
];

/** One DuckDB per WASM URL (undefined for the default), shared by every connection on the page. Aliases are global within it. */
type Engine = {
  db: () => Promise<AsyncDuckDB>;
  /** Terminate DuckDB if it was started. Never starts it. */
  stop: () => Promise<void>;
  attached: Map<string, { qualified: string; done: Promise<void> }>;
};
const engines = new Map<string | undefined, Engine>();

const engine = (wasm: string | undefined): Engine => {
  const found = engines.get(wasm);
  if (found) return found;
  let db: Promise<AsyncDuckDB> | null = null;
  const e: Engine = {
    db: async () => {
      const p = (db ??= boot(wasm).catch((err: unknown) => {
        if (db === p) {
          db = null;
          e.attached.clear();
        }
        throw err;
      }));
      const d = await p;
      // stop() ran while DuckDB was starting; it terminates this one.
      if (db !== p) throw new Error("DuckDB was stopped");
      return d;
    },
    stop: async () => {
      const started = db;
      db = null;
      e.attached.clear();
      // A failed start was already reported to the query that started it.
      await started?.then((d) => d.terminate(), () => undefined);
    },
    attached: new Map(),
  };
  engines.set(wasm, e);
  return e;
};

/** Stop every DuckDB the package started. A later query starts it again. */
export const closeAll = async (): Promise<void> => {
  const all = [...engines.values()];
  engines.clear();
  await Promise.all(all.map((e) => e.stop()));
};

/**
 * Connect to Queria datasets. Declare every dataset the SQL reads by its fully qualified name;
 * the SQL refers to it by alias, such as e_stat.census.population. Short names are never resolved.
 */
export const connect = ({ datasets, apiUrl = API, wasmUrl, token }: ConnectOptions): Connection & TableConnection => {
  const declared = aliases(datasets);
  const auth = async (): Promise<string | null> => (token === undefined ? null : typeof token === "string" ? token : await token());
  const rows = new Map<string, Promise<Dataset>>();
  /** The dataset row, looked up once. Pass the token when the caller has already asked for it. */
  const row = (qualified: string, token?: Promise<string | null>): Promise<Dataset> => {
    const p =
      rows.get(qualified) ??
      (token ?? auth())
        .then((t) => lookup(apiUrl, qualified, t))
        .catch((e: unknown) => {
          rows.delete(qualified);
          throw e;
        });
    rows.set(qualified, p);
    return p;
  };

  const prepared = new Map<string, Promise<Prepared>>();
  /** What attaching the alias needs, read once (prepare). A failure is read again by the next query. */
  const prepareOnce = (alias: string, token: Promise<string | null>): Promise<Prepared> => {
    const found = prepared.get(alias);
    if (found) return found;
    const p = Promise.all([row(declared.get(alias) ?? "", token), token])
      .then(([d, t]) => prepare(alias, d, t))
      .catch((e: unknown) => {
        if (prepared.get(alias) === p) prepared.delete(alias);
        throw e;
      });
    prepared.set(alias, p);
    return p;
  };

  /** Declared aliases the SQL references. Other three-part names are left to DuckDB (alias.column.field). */
  const used = (sql: string): string[] => datasetsIn(sql).filter((a) => declared.has(a));

  const ensure = async (e: Engine, db: AsyncDuckDB, alias: string, token: Promise<string | null>): Promise<void> => {
    const qualified = declared.get(alias) ?? "";
    const prev = e.attached.get(alias);
    if (prev && prev.qualified !== qualified)
      throw new Error(`Alias ${alias} is already used for ${prev.qualified} on this page. Declare ${qualified} with another alias`);
    const done =
      prev?.done ??
      prepareOnce(alias, token)
        .then((p) => attach(db, alias, p))
        .catch((err: unknown) => {
          e.attached.delete(alias);
          throw err;
        });
    e.attached.set(alias, { qualified, done });
    await done;
  };

  /** Start DuckDB, attach the datasets the SQL reads, and run fn on a connection. Errors get hints of what to try. */
  const run = async <T,>(query: string, fn: (conn: AsyncDuckDBConnection) => Promise<T>, schema?: string): Promise<T> => {
    const eng = engine(wasmUrl);
    const aliasesUsed = used(query);
    // Look up the datasets while DuckDB starts. The token function is called once per query.
    const token = auth();
    // Read what attaching needs for every declared dataset, not only the ones this SQL reads: a page's later
    // queries read the others, and reading them now overlaps with DuckDB starting and with this query.
    // A failure here is reported by the query that reads that dataset.
    for (const a of declared.keys()) prepareOnce(a, token).catch(() => undefined);
    const [db, t, ds] = await Promise.all([eng.db(), token, Promise.all(aliasesUsed.map((a) => row(declared.get(a) ?? "", token)))]);
    // Data files are read by the DuckDB worker, so hand it the token and the hosts it may go to.
    if (t !== null) setAuth(db, t, [...new Set(ds.map((d) => new URL(d.catalog_url).origin))]);
    await Promise.all(aliasesUsed.map((a) => ensure(eng, db, a, token)));
    const once = async (): Promise<T> => {
      const conn = await db.connect();
      try {
        if (schema !== undefined) await conn.query(useSchemaSql(schema));
        return await fn(conn);
      } finally {
        await conn.close();
      }
    };
    try {
      return await withSpatial(db, query, once);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const next = hints(message, ds, datasetsIn(query).filter((a) => !declared.has(a)));
      throw next.length === 0 ? e : new Error([message, ...next].join("\n"), { cause: e });
    }
  };

  // flechette decodes DECIMAL, BIGINT and HUGEINT to numbers, lists to arrays and structs to objects.
  const sql = <T,>(query: string): Promise<T[]> =>
    run(query, async (conn) => {
      const { tableFromIPC } = await import("@uwdata/flechette");
      return tableFromIPC(await arrowIpc(conn, query)).toArray() as T[];
    });

  const arrow = (query: string, { schema }: { schema?: string } = {}): Promise<Uint8Array> => run(query, (conn) => arrowIpc(conn, query), schema);

  const sources = (query?: string): Promise<Dataset[]> =>
    Promise.all((query === undefined ? [...declared.keys()] : used(query)).map((a) => row(declared.get(a) ?? "")));

  const shareUrl = (query: string): Promise<string> =>
    shareLink(sharePayload(query, used(query).map((alias) => ({ alias, qualifiedName: declared.get(alias) ?? "" }))));

  const loadTable: TableConnection["loadTable"] = async (name, ipc, { schema }) => {
    const db = await engine(wasmUrl).db();
    const conn = await db.connect();
    try {
      await conn.query(useSchemaSql(schema));
      await conn.insertArrowFromIPCStream(ipc, { name, schema, create: true });
    } finally {
      await conn.close();
    }
  };
  const releaseSchema = async (schema: string) => {
    if (!/^q_replay_[0-9]+$/.test(schema)) throw Error("Invalid replay schema");
    await arrow(`DROP SCHEMA IF EXISTS memory.${schema} CASCADE`);
  };
  return { sql, arrow, sources, shareUrl, loadTable, releaseSchema };
};

/** What queria.io/s opens: a document with one block that shows the result of the SQL as a table. */
export const sharePayload = (sql: string, datasets: readonly { alias: string; qualifiedName: string }[]) => ({
  version: 3,
  title: "Queria",
  layout: "flow",
  ...(datasets.length > 0 && { datasets }),
  // On its own lines, so that a comment at the end of the SQL does not take the closing parenthesis with it.
  data: { result: { type: "table", query: `SELECT * FROM (\n${sql.trim().replace(/(\s*;)+$/, "")}\n)` } },
  params: {},
  blocks: [{ id: "b1", type: "spec", spec: { input: "table", from: "result" } }],
});

/** Deflate the text and write it as URL-safe Base64, as queria.io/s reads it. */
const deflate64 = async (text: string): Promise<string> => {
  const deflated = new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(deflated).arrayBuffer());
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

/** The queria.io page that runs the SQL of the payload and shows the result. It needs no login. */
export const shareLink = async (payload: object, site = "https://queria.io"): Promise<string> => `${site}/s#${await deflate64(JSON.stringify(payload))}`;

/** Read a list of datasets from an HTML attribute: "queria/e_stat queria/jma" or "a=alice/x b=bob/x". */
export const parseDatasets = (attr: string): Declared => {
  const pairs = attr
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((w) => (w.includes("=") ? w.split("=", 2) : [w.split("/")[1] ?? "", w]));
  // Object.fromEntries would keep only the last of two datasets with one alias.
  if (new Set(pairs.map(([alias]) => alias)).size !== pairs.length)
    throw new Error("Two datasets share an alias. Declare them as alias=name");
  return Object.fromEntries(pairs);
};

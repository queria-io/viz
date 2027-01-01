import type { AsyncDuckDB, AsyncDuckDBConnection } from "@duckdb/duckdb-wasm";
import type { Dataset, SourceConnection, TableConnection } from "../connection.js";
import { boot } from "../boot.js";
import { withSpatial, useSchemaSql, arrowIpc } from "../duckdb-query.js";
import { datasetsIn } from "../sql.js";
import { loadFailureHint } from "../fetch.js";
import { workerAuth, setAuth } from "./auth.js";
import { attach, prepare, type Prepared } from "./catalog.js";
import { aliases, lookup, type Declared } from "./datasets.js";
import { shareLink, sharePayload } from "./share.js";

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

export type Connection = SourceConnection & {
  /** Run SQL and return rows as plain objects. Datasets the SQL references are attached on first use. */
  sql: <T = Record<string, unknown>>(sql: string) => Promise<T[]>;
  /**
   * A queria.io link that opens the SQL with the datasets it reads, so readers can rerun and change it. No login is
   * needed to open it.
   */
  shareUrl: (sql: string) => Promise<string>;
};

const API = "https://api.queria.io";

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
      const p = (db ??= boot(wasm, workerAuth).catch((err: unknown) => {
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

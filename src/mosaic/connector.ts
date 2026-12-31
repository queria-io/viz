import type { Connector } from "@uwdata/mosaic-core";
import type { Connection, TableConnection } from "../client.js";

type Request = { type: string; sql: string };

/**
 * A Mosaic Connector that runs SQL in the connection's DuckDB. Datasets the SQL names are attached on first use.
 * `schema` keeps the tables Mosaic creates (sources and pre-aggregates) in a schema of their own.
 */
export const queriaConnector = (q: Pick<Connection, "arrow">, { schema }: { schema?: string } = {}): Connector =>
  ({
    query: async ({ type, sql }: Request) => {
      const bytes = await q.arrow(sql, { schema });
      return type === "exec" ? undefined : bytes;
    },
  }) as Connector;

/** SQL Mosaic sent and its result, as Base64 of Arrow IPC bytes. Statements that return nothing are not kept. */
export type Answers = Record<string, string>;

export const base64 = (bytes: Uint8Array): string => {
  let text = "";
  // Spread in chunks: one String.fromCharCode call with a large result overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const unbase64 = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export const bytesOf = (res: unknown): Uint8Array => {
  if (res instanceof Uint8Array) return res;
  if (res instanceof ArrayBuffer) return new Uint8Array(res);
  throw new Error("The connector returned no Arrow IPC bytes");
};

/** Pass every query to `inner` and keep the answers, so the same views can be drawn later without DuckDB. */
export const recordingConnector = (inner: Connector): Connector & { answers: Answers; stop: () => void } => {
  const answers: Answers = {};
  let recording = true;
  const query = async (req: Request, options?: object) => {
    const res = await (inner.query as (r: Request, o?: object) => Promise<unknown>)(req, options);
    if (recording && req.type !== "exec") answers[req.sql] = base64(bytesOf(res));
    return res;
  };
  // After stop(), answers are not kept: the record is of the first view.
  return { answers, query, stop: () => (recording = false) } as Connector & { answers: Answers; stop: () => void };
};

/**
 * The answers recorded from a document, with the version of each dataset they were read from (qualified name to
 * version ID). The caller validates versions before replaying a snapshot with tables.
 */
export type Recorded = {
  versions: Record<string, string>;
  answers: Answers;
  /** Complete Arrow IPC streams keyed by the document's table names. */
  tables?: Record<string, string>;
};

export type { TableConnection };

/** Capture bounded snapshots outside the answer recorder. Never keep a partial set. */
export async function recordTables(inner: Connector, names: string[]): Promise<Answers | undefined> {
  if (!names.length) return;
  const { tableFromIPC } = await import("@uwdata/flechette");
  const tables: Answers = Object.create(null);
  for (const name of names) {
    const sql = 'SELECT * FROM "' + name.replaceAll('"', '""') + '" LIMIT 10001';
    const bytes = bytesOf(await inner.query({ type: "arrow", sql }));
    if (tableFromIPC(bytes).numRows > 10000) return;
    tables[name] = base64(bytes);
  }
  return tables;
}

/** Restore once, including when several charts miss concurrently. Only derived SQL reaches this connector. */
export function tableFallback(
  tables: Answers, schema: string, open: () => TableConnection | Promise<TableConnection>,
): Connector & { release(): void } {
  let ready: Promise<TableConnection> | undefined;
  let opened: TableConnection | undefined;
  const restore = async () => {
    const db = await open();
    opened = db;
    for (const [name, text] of Object.entries(tables))
      await db.loadTable(name, unbase64(text), { schema });
    return db;
  };
  return {
    release() {
      void ready?.finally(() => opened?.releaseSchema?.(schema)).catch(() => undefined);
    },
    query: async ({ type, sql }: Request) => {
      const db = await (ready ??= restore());
      const bytes = await db.arrow(sql, { schema });
      return type === "exec" ? undefined : bytes;
    },
  } as Connector & { release(): void };
}

/** The version ID of each dataset, from the catalog URL the API returned (`?v=`) */
export const versionsOf = (datasets: readonly { qualified_name: string; catalog_url: string; versioned_catalog_url?: string }[]): Record<string, string> =>
  Object.fromEntries(
    datasets.flatMap((d) => {
      const v = new URL(d.versioned_catalog_url ?? d.catalog_url).searchParams.get("v");
      return v === null ? [] : [[d.qualified_name, v]];
    }),
  );

/** Whether the answers were recorded from the versions read now */
export const sameVersions = (recorded: Record<string, string>, now: Record<string, string>): boolean =>
  Object.entries(recorded).every(([name, v]) => now[name] === v);

export type ReplayConnector = Connector & {
  live: () => void;
  /** Whether a query is answered without starting the fallback: it is recorded, or the fallback has already started */
  has: (sql: string) => boolean;
};

/** Whether answers were recorded with the queries of one moment merged into one, whose columns Mosaic names col0, col1 */
export const hasMerged = (answers: Answers): boolean => Object.keys(answers).some((sql) => sql.includes(' AS "col0"'));

/** The error of a query that has no recorded answer and no fallback. */
export class NoAnswerError extends Error {
  constructor(readonly sql: string) {
    super(`No recorded answer for: ${sql}`);
    this.name = "NoAnswerError";
  }
}

/**
 * Answer queries from a record. Statements that return nothing (CREATE TABLE and the like) do nothing, so no
 * DuckDB starts. A query that is not in the record goes to `fallback`, such as queriaConnector; without one it fails
 * with a NoAnswerError.
 */
export const replayConnector = (answers: Answers, { fallback }: { fallback?: Connector } = {}): ReplayConnector => {
  const run = fallback?.query as ((r: Request, o?: object) => Promise<unknown>) | undefined;
  // The fallback needs the tables the statements create. They are kept, and run there once a query misses.
  const execs: Request[] = [];
  let ready: Promise<unknown> | null = null;
  let replaying = true;
  const query = async (req: Request, options?: object): Promise<unknown> => {
    if (req.type === "exec") {
      if (ready === null) execs.push(req);
      else await (ready = ready.then(() => run?.(req)));
      return undefined;
    }
    const hit = replaying ? answers[req.sql] : undefined;
    if (hit !== undefined) return unbase64(hit);
    if (!run) throw new NoAnswerError(req.sql);
    ready ??= execs.reduce<Promise<unknown>>((p, e) => p.then(() => run(e)), Promise.resolve());
    await ready;
    return run(req, options);
  };
  // After live(), every query goes to the fallback, such as when the data the record was made from have changed.
  return {
    query,
    live: () => (replaying = false),
    has: (sql: string) => (replaying && answers[sql] !== undefined) || (run !== undefined && (ready !== null || !replaying)),
  } as ReplayConnector;
};

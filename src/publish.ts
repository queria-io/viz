import { Type, tableFromIPC, type DataType } from "@uwdata/flechette";
import type { Connection, Dataset } from "./client.js";
import type { Doc } from "./mosaic/doc.js";
import { preaggregateDoc } from "./mosaic/preaggregate.js";
import { lit } from "./sql.js";

type Reader = Pick<Connection, "arrow" | "sources">;
export type AggregateStore = {
  get(key: string): Promise<string | null>;
  put(key: string, json: string): Promise<void>;
};
export type PublishOptions = {
  /** Scope to the publisher, audience and input bindings. Change it when those bindings change. */
  namespace: string;
  /** Full dataset names to immutable FDL commit IDs. */
  commits: Readonly<Record<string, string>>;
  connect(): Reader | Promise<Reader>;
  store: AggregateStore;
};

const format = "viz-aggregate-v1";
const digest = async (text: string) => {
  const buffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buffer), (n) => n.toString(16).padStart(2, "0")).join("");
};

function checkSources(sources: Dataset[], pins: [string, string][]) {
  const actual = new Map<string, string>();
  for (const source of sources) {
    for (const value of [source.catalog_url, source.versioned_catalog_url]) {
      if (value === undefined) continue;
      const u = new URL(value);
      if (u.username || u.password || u.hash || [...u.searchParams.keys()].some((k) => k !== "v"))
        throw Error("Only public catalog URLs can be published");
    }
    const url = new URL(source.versioned_catalog_url ?? source.catalog_url);
    const id = /\/rest\/([^/]+)\/?$/.exec(url.pathname)?.[1] ??
      (url.pathname.endsWith("/metadata.db") ? url.searchParams.get("v") : null);
    if (!id || actual.has(source.qualified_name)) throw Error("Missing or duplicate FDL version");
    actual.set(source.qualified_name, id);
  }
  if (pins.length !== actual.size || pins.some(([name, id]) => !id || actual.get(name) !== id))
    throw Error("FDL commits do not match the declared inputs");
}

function columnType(type: DataType): string {
  switch (type.typeId) {
    case Type.Dictionary: return columnType(type.dictionary);
    case Type.Utf8: return "VARCHAR";
    case Type.Bool: return "BOOLEAN";
    case Type.Int: return "BIGINT";
    case Type.Decimal:
      if (type.scale === 0) return "BIGINT";
  }
  throw Error("Unsupported aggregate column type");
}

// Keep numeric text exact until the reader casts it. VALUES also needs a type for all-null columns.
function literal(value: unknown) {
  if (value === null) return "NULL";
  if (typeof value === "string" && !value.includes("\0")) return lit(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if ((typeof value === "bigint" || typeof value === "number") && Number.isSafeInteger(Number(value)))
    return lit(String(value));
  throw RangeError("Unsafe aggregate value");
}

function inlineQuery(bytes: Uint8Array) {
  const table = tableFromIPC(bytes, { useBigInt: true, useDecimalInt: true });
  if (!table.numRows || table.numRows > 10000) throw RangeError("Expected 1 to 10000 aggregate rows");
  const fields = table.schema.fields;
  const names = new Set<string>();
  const projections = fields.map(({ name, type }, i) => {
    if (!/^[a-z_]\w*$/i.test(name) || names.has(name.toLowerCase())) throw Error("Invalid aggregate column");
    names.add(name.toLowerCase());
    return 'CAST(c' + i + ' AS ' + columnType(type) + ') AS "' + name + '"';
  });
  const rows = table.toArray().map((row) => "(" + fields.map(({ name }) => literal(row[name])).join(",") + ")");
  return "SELECT " + projections.join(",") + " FROM (VALUES " + rows.join(",") + ") AS v(" +
    fields.map((_, i) => "c" + i).join(",") + ")";
}

type Published = { doc: Doc; sources: Dataset[] };

/** Load a trusted publisher's document. The checksum detects corruption, not a malicious publisher. */
export async function readAggregates(json: string, key: string): Promise<Published> {
  const { payload, checksum } = JSON.parse(json);
  if (payload?.format !== format || payload.key !== key || await digest(JSON.stringify(payload)) !== checksum)
    throw Error("Invalid published aggregates");
  checkSources(payload.sources, payload.pins);
  return { doc: payload.doc, sources: payload.sources };
}

/** Publish one static aggregate SELECT, which may join multiple pinned inputs. */
export async function publishAggregates(doc: Doc, options: PublishOptions) {
  const { namespace, commits, store } = options;
  const pins = Object.entries(commits).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  if (!namespace.trim() || !pins.length || pins.some(([name, id]) => !/^[\w-]+\/[\w-]+$/.test(name) || !id))
    throw Error("Expected a namespace and pinned datasets");
  // Snapshot the JSON document before yielding. Never publish an ungrouped fallback or a dimension table.
  const input: Doc = JSON.parse(JSON.stringify(doc));
  const plan = preaggregateDoc(input);
  const names = Object.keys(plan.data ?? {});
  const table = plan.data?.[names[0]];
  if (plan === input || names.length !== 1 || table?.type !== "table" || table === input.data?.[names[0]])
    throw Error("Expected one eligible aggregate table");
  const key = await digest(JSON.stringify([format, namespace, pins, input]));
  const cached = await store.get(key);
  if (cached !== null) {
    const { sources } = await readAggregates(cached, key);
    checkSources(sources, pins);
    return { key, json: cached, reused: true };
  }
  const connection = await options.connect();
  // Do not copy extra account or request fields returned by a custom connection.
  const sources = (await connection.sources(table.query)).map(
    ({ qualified_name, catalog_url, versioned_catalog_url, title, page_url, licenses }) => ({
      qualified_name, catalog_url, versioned_catalog_url, title, page_url,
      licenses: licenses?.map(({ id, title, url }) => ({ id, title, url })),
    }),
  );
  checkSources(sources, pins);
  const query = inlineQuery(await connection.arrow(table.query));
  checkSources(await connection.sources(table.query), pins);
  const published = { ...plan, data: { [names[0]]: { type: "table", query } } };
  const payload = { format, key, pins, sources, doc: published };
  const json = JSON.stringify({ payload, checksum: await digest(JSON.stringify(payload)) });
  await store.put(key, json);
  return { key, json, reused: false };
}

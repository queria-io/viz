import type { Dataset } from "../connection.js";
import { fetchFrom } from "../fetch.js";

/** Datasets to read, by fully qualified name. An array uses each name's last part as the SQL alias. */
export type Declared = readonly string[] | Readonly<Record<string, string>>;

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

import type { Doc } from "./doc.js";
import type { TableOptions } from "./table.js";

export type TableView = { query: string; options: TableOptions & { from: string } };

/** Only a single, unlinked table over a SQL view can bypass the spec compiler.
 * Leave param references, formatters and all other data definitions to Mosaic. */
export function tableView(doc: Doc, read: readonly Record<string, unknown>[]): TableView | undefined {
  if (doc.layout !== "flow" || doc.blocks.length !== 1 || doc.blocks[0].type !== "spec" ||
      read.length !== 1 || Object.keys(doc.params ?? {}).length || Object.keys(doc.data ?? {}).length !== 1) return;
  const { input, from, columns, rowBatch, height, virtualRows, ...rest } = read[0];
  if (input !== "table" || virtualRows !== true || Object.keys(rest).length ||
      typeof from !== "string" || !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(from) ||
      typeof height !== "number" || (rowBatch !== undefined && typeof rowBatch !== "number") ||
      !Array.isArray(columns) || !columns.every((c) => typeof c === "string" && !c.startsWith("$"))) return;
  const source = doc.data?.[from];
  if (source?.type !== "table" || source.view !== true || !source.query ||
      !Object.keys(source).every((key) => ["type", "view", "query"].includes(key))) return;
  return { query: source.query, options: { from, columns, rowBatch, height, virtualRows } };
}

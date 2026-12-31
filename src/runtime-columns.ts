import { bool, float64, int32, tableFromArrays, tableToIPC, type Table } from "@uwdata/flechette";
import type { ScanOptions } from "squirreling";
import type { Rows, Types, ScanTable } from "./sql/types.js";

type Vector = Int32Array | Float64Array;
type Histogram = { key: string; groups: Int32Array; counts: BigInt64Array };
export type ColumnTable = ScanTable & {
  vectors: Record<string, Vector>;
  histogram?: Histogram;
  materialize(): Rows;
};

// Keep a private snapshot. A Flechette column may be a view of caller-owned IPC.
export function columnTable(table: Table, columns: string[], types: Types, callerBuffer?: ArrayBufferLike): ColumnTable | undefined {
  if (!table.numRows || columns.some(k => !["INTEGER", "DOUBLE"].includes(types[k]))) return;
  const { numRows } = table;
  const vectors: Record<string, Vector> = Object.create(null);
  for (const name of columns) {
    const column = table.getChild(name);
    if (!column || column.nullCount) return;
    const values = column.toArray();
    if (!(values instanceof Int32Array || values instanceof Float64Array)) return;
    // Decoded Base64 and coalesced batches are already private to the viewer.
    vectors[name] = values.buffer === callerBuffer ? values.slice() : values;
  }
  const row = (i: number, names: string[]) => {
    const result: Record<string, number> = {};
    for (const k of names) result[k] = vectors[k][i];
    return result;
  };
  return {
    types, columns, vectors, numRows,
    materialize: () => Array.from({ length: numRows }, (_, i) => row(i, columns)),
    // General SQL still uses the engine. Build only the requested cells as it scans.
    scan({ columns: names = columns, signal }: ScanOptions) {
      return {
        appliedWhere: false, appliedLimitOffset: false,
        async *rows() {
          for (let i = 0; i < numRows; ++i) {
            signal?.throwIfAborted();
            const resolved = row(i, names);
            const cells: Record<string, () => Promise<number>> = {};
            for (const k of names) cells[k] = async () => resolved[k];
            yield { columns: names, cells, resolved };
          }
        },
      };
    },
  };
}

export function projectColumns(table: ColumnTable, names: string[], key?: string, selected?: Set<number>) {
  const entries: [string, Vector][] = names.map(name => [name, table.vectors[name]]);
  if (key && selected) {
    const keys = table.vectors[key];
    const indices = new Uint32Array(keys.length);
    let size = 0;
    for (let i = 0; i < keys.length; ++i) if (selected.has(keys[i])) indices[size++] = i;
    // An empty typed array has no Arrow batch to infer a field type from.
    if (!size) {
      const types = Object.fromEntries(entries.map(([name, src]) => [name, src instanceof Int32Array ? int32() : float64()]));
      return tableToIPC(tableFromArrays(entries.map(([name]): [string, number[]] => [name, []]), { types }), { format: "stream" })!;
    }
    for (const pair of entries) {
      const src = pair[1];
      const out = src instanceof Int32Array ? new Int32Array(size) : new Float64Array(size);
      for (let i = 0; i < size; ++i) out[i] = src[indices[i]];
      pair[1] = out;
    }
  }
  return tableToIPC(tableFromArrays(entries), { format: "stream" })!;
}

export function countColumns(table: ColumnTable, key: string, measure: string, marker?: string, selected?: Set<number>) {
  let histogram = table.histogram;
  if (histogram?.key !== key) {
    const bins = new Map<number, number>();
    for (const value of table.vectors[key]) {
      bins.set(value, (bins.get(value) ?? 0) + 1);
      if (bins.size > 4096) return;
    }
    const groups = Int32Array.from(bins.keys()).sort();
    const counts = new BigInt64Array(groups.length);
    for (let i = 0; i < groups.length; ++i) counts[i] = BigInt(bins.get(groups[i])!);
    histogram = table.histogram = { key, groups, counts };
  }
  const { groups, counts } = histogram;
  const entries: [string, Int32Array | BigInt64Array | boolean[]][] = [[key, groups], [measure, counts]];
  if (marker && selected) entries.push([marker, Array.from(groups, value => selected.has(value))]);
  return tableToIPC(tableFromArrays(entries, { types: marker ? { [marker]: bool() } : {} }), { format: "stream" })!;
}

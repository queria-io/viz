import { unbase64 } from "./base64.js";
import { columnTable } from "./runtime-columns.js";
import { DateUnit, Precision, TimeUnit, Type, tableFromIPC, type DataType } from "@uwdata/flechette";
import type { Types } from "./sql/types.js";

function sqlType(t: DataType): string {
  switch (t.typeId) {
    case Type.Dictionary: return sqlType(t.dictionary);
    case Type.Null: return "NULL";
    case Type.Bool: return "BOOLEAN";
    case Type.Utf8:
    case Type.LargeUtf8:
    case Type.Utf8View: return "VARCHAR";
    case Type.Int: {
      const name = { 8: "TINYINT", 16: "SMALLINT", 32: "INTEGER", 64: "BIGINT" }[t.bitWidth];
      if (name) return (t.signed ? "" : "U") + name;
      break;
    }
    case Type.Float:
      if (t.precision === Precision.DOUBLE) return "DOUBLE";
      if (t.precision === Precision.SINGLE) return "FLOAT";
      break;
    case Type.Date:
      if (t.unit === DateUnit.DAY) return "DATE";
      break;
    case Type.Timestamp:
      if (t.timezone === "UTC" && t.unit === TimeUnit.MICROSECOND) return "TIMESTAMPTZ";
      if (!t.timezone) return ["TIMESTAMP_S", "TIMESTAMP_MS", "TIMESTAMP", "TIMESTAMP_NS"][t.unit];
      break;
    case Type.Decimal:
      if (t.precision >= 1 && t.precision <= 38 && t.scale >= 0 && t.scale <= t.precision)
        return `DECIMAL(${t.precision},${t.scale})`;
      break;
  }
  throw new TypeError("Unsupported recorded Arrow type: " + t.typeId);
}

/** Read integer and fixed-point data before any conversion to floating point. */
export function recordedTable(input: Uint8Array | string) {
  const ipc = typeof input === "string" ? unbase64(input) : input;
  const table = tableFromIPC(ipc, { useBigInt: true, useBigIntTimestamp: true, useDecimalInt: true });
  const names = new Set<string>();
  const types: Types = Object.create(null);
  const columns = table.schema.fields.map(({ name, type }) => {
    if (!name || name in Object.prototype || names.has(name.toLowerCase())) throw Error("Invalid recorded column: " + name);
    names.add(name.toLowerCase());
    types[name] = sqlType(type);
    return name;
  });
  const numeric = columnTable(table, columns, types, typeof input === "string" ? undefined : input.buffer);
  if (numeric) return numeric;
  const rows = table.toArray().map(row => {
    const out: Record<string, unknown> = {};
    for (const name of columns) {
      const value = row[name];
      const type = types[name];
      if (value == null || type.startsWith("TIMESTAMP")) out[name] = value;
      else if (type.startsWith("DECIMAL")) {
        if (!Number.isSafeInteger(Number(value))) throw RangeError("Unsafe recorded decimal");
        // memory() validates the exact round trip through Squirreling's numeric representation.
        out[name] = value + "e-" + type.slice(type.indexOf(",") + 1, -1);
      } else if (typeof value === "bigint") {
        if (!Number.isSafeInteger(Number(value))) throw RangeError("Unsafe recorded integer");
        out[name] = Number(value);
      } else out[name] = value;
    }
    return out;
  });
  return { rows, columns, types };
}

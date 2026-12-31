import {
  type DataType, type DecimalType, Type, TimeUnit, tableFromArrays, tableToIPC, decimal128, float32, float64,
  int8, int16, int32, int64, uint8, uint16, uint32, uint64, utf8, bool, dateDay, timeMicrosecond, timestamp, binary, nullType,
} from "@uwdata/flechette";
import type { Rows, Types } from "./types.js";

const scalar = new Map<string, DataType>(Object.entries({
  NULL: nullType(), VARCHAR: utf8(), TEXT: utf8(), BOOLEAN: bool(), BLOB: binary(),
  TINYINT: int8(), SMALLINT: int16(), INT: int32(), INTEGER: int32(), BIGINT: int64(),
  UTINYINT: uint8(), USMALLINT: uint16(), UINTEGER: uint32(), UBIGINT: uint64(),
  // The standard connection returns HUGEINT as Decimal128 even when it casts DECIMAL to DOUBLE.
  HUGEINT: decimal128(38, 0), REAL: float32(), FLOAT: float32(), DOUBLE: float64(),
  DATE: dateDay(), TIME: timeMicrosecond(), TIMESTAMP: timestamp(TimeUnit.MICROSECOND),
  TIMESTAMP_S: timestamp(TimeUnit.SECOND), TIMESTAMP_MS: timestamp(TimeUnit.MILLISECOND),
  TIMESTAMP_NS: timestamp(TimeUnit.NANOSECOND), TIMESTAMPTZ: timestamp(TimeUnit.MICROSECOND, "UTC"),
  "TIMESTAMP WITH TIME ZONE": timestamp(TimeUnit.MICROSECOND, "UTC"),
}));

function physicalType(sql: string | undefined, castDecimalToDouble: boolean): DataType | undefined {
  if (!sql || sql === "UNKNOWN") return;
  const name = sql.trim().toUpperCase();
  const m = /^(?:DECIMAL|NUMERIC)\s*\(\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(name);
  if (m) {
    const p = Number(m[1]), s = Number(m[2]);
    if (p < 1 || p > 38 || s > p) throw new RangeError("Invalid decimal: " + sql);
    return castDecimalToDouble ? float64() : decimal128(p, s);
  }
  const type = scalar.get(name);
  if (!type) throw new TypeError("Unsupported Arrow type: " + sql);
  return type;
}

// Multiplying a number such as 1.15 by 100 and truncating would give 114.
// Encode unscaled digits directly. Large decimals require a string or bigint.
function unscaled(value: unknown, { precision, scale }: DecimalType): bigint {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!m) throw new TypeError("Invalid decimal value");
  const shift = scale + Number(m[4] ?? 0) - (m[3]?.length ?? 0);
  const digits = m[2] + (m[3] ?? "");
  if (shift > precision || shift < -digits.length) throw new RangeError("Decimal out of range");
  let n = BigInt(m[1] + digits);
  if (shift < 0) {
    const divisor = 10n ** BigInt(-shift);
    if (n % divisor) throw new RangeError("Decimal would lose fractional digits");
    n /= divisor;
  } else n *= 10n ** BigInt(shift);
  if ((n < 0n ? -n : n) >= 10n ** BigInt(precision)) throw new RangeError("Decimal overflow");
  if (typeof value === "number" && !Number.isSafeInteger(Number(n))) throw new RangeError("Unsafe decimal");
  return n;
}

function checkedInteger(n: bigint, bits: number, signed: boolean): bigint {
  if ((signed ? BigInt.asIntN : BigInt.asUintN)(bits, n) !== n) throw new RangeError("Integer overflow");
  return n;
}

function convert(value: unknown, type?: DataType): unknown {
  if (value == null || !type) return value;
  switch (type.typeId) {
    case Type.Decimal: return unscaled(value, type);
    case Type.Int: {
      if (typeof value === "number" && !Number.isSafeInteger(value)) throw new RangeError("Unsafe integer");
      if (typeof value !== "bigint" && typeof value !== "number" && !(typeof value === "string" && /^[+-]?\d+$/.test(value))) {
        throw new TypeError("Expected an integer");
      }
      const n = checkedInteger(BigInt(value), type.bitWidth, type.signed);
      return type.bitWidth === 64 ? n : Number(n);
    }
    case Type.Float: return Number(value);
    case Type.Bool:
      if (typeof value !== "boolean") throw new TypeError("Expected boolean");
      return value;
    case Type.Date:
    case Type.Timestamp: {
      if (typeof value === "bigint" && type.typeId === Type.Timestamp) return checkedInteger(value, 64, true);
      const ms = value instanceof Date ? value.getTime() : value;
      if (typeof ms !== "number" || !Number.isSafeInteger(ms)) throw new TypeError("Expected a Date or integer epoch milliseconds");
      if (type.typeId === Type.Date) return ms;
      // Flechette expects bigint timestamps already in the output unit.
      if (type.unit === TimeUnit.SECOND && ms % 1000) throw new RangeError("Timestamp would lose milliseconds");
      const n = BigInt(ms);
      if (type.unit === TimeUnit.SECOND) return n / 1000n;
      if (type.unit === TimeUnit.MILLISECOND) return n;
      return checkedInteger(n * (type.unit === TimeUnit.MICROSECOND ? 1000n : 1000000n), 64, true);
    }
    default: return value;
  }
}

export function encode(rows: Rows, columns: string[], types: Types = {}, { castDecimalToDouble = true } = {}): Uint8Array {
  const hints: Record<string, DataType> = Object.create(null);
  const entries: [string, unknown[]][] = columns.map((name) => {
    const type = physicalType(Object.hasOwn(types, name) ? types[name] : undefined, castDecimalToDouble);
    if (type) hints[name] = type;
    return [name, rows.map(row => convert(row[name], type))];
  });
  return tableToIPC(tableFromArrays(entries, { types: hints }), { format: "stream" })!;
}

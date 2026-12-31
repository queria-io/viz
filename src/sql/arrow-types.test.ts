import { decimal128, float64, int32, int64, tableFromIPC, utf8 } from "@uwdata/flechette";
import { expect, it } from "vitest";
import { encode } from "./arrow-types.js";

it("retains SQL field order and types in empty and all-null results", () => {
  const types = { i: "INTEGER", id: "BIGINT", s: "VARCHAR", total: "HUGEINT", d: "DECIMAL(12,2)" };
  const columns = ["id", "i", "s", "total", "d"];
  for (const rows of [[], [{ id: null, i: null, s: null, total: null, d: null }]]) {
    const table = tableFromIPC(encode(rows, columns, types));
    expect(table.schema.fields.map(f => f.name)).toEqual(columns);
    expect(table.schema.fields.map(f => f.type)).toEqual([int64(), int32(), utf8(), decimal128(38, 0), float64()]);
    expect(table.numRows).toBe(rows.length);
  }
});

it("keeps decimal digits and signed timestamps through IPC", () => {
  const bytes = encode(
    [{ price: 1.15, time: -1234567n }, { price: "-9007199254740993.01", time: new Date(1234) }],
    ["price", "time"], { price: "DECIMAL(20,2)", time: "TIMESTAMP" }, { castDecimalToDouble: false },
  );
  const table = tableFromIPC(bytes, { useDecimalInt: true, useBigIntTimestamp: true });
  expect(table.toArray().map(row => [row.price, row.time])).toEqual([
    [115n, -1234567n], [-900719925474099301n, 1234000n],
  ]);
});

it("rejects integer overflow, decimal truncation and unsafe timestamps", () => {
  const value = (x: unknown, type: string) => encode([{ x }], ["x"], { x: type }, { castDecimalToDouble: false });
  expect(() => value(2147483648, "INTEGER")).toThrow("Integer overflow");
  expect(() => value(2 ** 53, "BIGINT")).toThrow("Unsafe integer");
  expect(() => value(2 ** 53, "HUGEINT")).toThrow("Unsafe decimal");
  expect(() => value("0.001", "DECIMAL(3,2)")).toThrow("fractional digits");
  expect(() => value("10.00", "DECIMAL(3,2)")).toThrow("Decimal overflow");
  expect(() => value(1n << 63n, "TIMESTAMP")).toThrow("Integer overflow");
  expect(() => value(new Date(1), "TIMESTAMP_S")).toThrow("lose milliseconds");
});

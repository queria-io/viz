import { tableFromArrays, tableToIPC } from "@uwdata/flechette";
import { expect, it, vi } from "vitest";
import { unbase64 } from "./base64.js";
import { base64 } from "./mosaic/connector.js";
import { recordedTable } from "./runtime-table.js";
import { viewerConnection } from "./runtime.js";

it("uses native decoding when available and keeps the atob fallback byte-exact", () => {
  const original = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");
  const bytes = Uint8Array.from({ length: 65537 }, (_, i) => i % 256);
  const text = base64(bytes);
  try {
    Object.defineProperty(Uint8Array, "fromBase64", { configurable: true, value: undefined });
    expect(unbase64(text)).toEqual(bytes);
    expect(unbase64(" YQ\n")).toEqual(Uint8Array.of(97));
    expect(() => unbase64("!")).toThrow();
    const decode = vi.fn(() => bytes);
    Object.defineProperty(Uint8Array, "fromBase64", { configurable: true, value: decode });
    expect(unbase64(text)).toBe(bytes);
    expect(decode).toHaveBeenCalledWith(text);
  } finally {
    if (original) Object.defineProperty(Uint8Array, "fromBase64", original);
    else Reflect.deleteProperty(Uint8Array, "fromBase64");
  }
});

it("keeps views into privately decoded IPC but isolates caller-owned bytes", () => {
  const bytes = tableToIPC(tableFromArrays({ g: Int32Array.of(1, 2), x: Float64Array.of(1.5, 2.5) }), { format: "stream" })!;
  const direct = recordedTable(base64(bytes));
  const fromBytes = recordedTable(bytes);
  if (!("vectors" in direct && "vectors" in fromBytes)) throw Error("Expected typed columns");
  expect(direct.vectors.g.buffer).toBe(direct.vectors.x.buffer);
  expect(fromBytes.vectors.x.buffer).not.toBe(bytes.buffer);
  bytes.fill(0);
  expect(fromBytes.vectors.g).toEqual(Int32Array.of(1, 2));
  expect(fromBytes.vectors.x).toEqual(Float64Array.of(1.5, 2.5));
});

it("matches binary input and leaves the previous table intact on decode failure", async () => {
  const db = viewerConnection();
  try {
    const binary = { schema: "binary" }, text = { schema: "text" };
    for (const x of [Float64Array.of(1, 2, 3), ["one", null, "three"]]) {
      const bytes = tableToIPC(tableFromArrays({ g: Int32Array.of(1, 2, 1), x }, { maxBatchRows: 2 }), { format: "stream" })!;
      await db.loadTable("t", bytes, binary);
      await db.loadTable("t", base64(bytes), text);
      await expect(db.loadTable("t", "@@@", text)).rejects.toThrow();
      for (const sql of ["SELECT g, COUNT(g) AS n FROM t GROUP BY g ORDER BY g", "SELECT x FROM t WHERE g IN (2)"]) {
        expect(await db.arrow(sql, text)).toEqual(await db.arrow(sql, binary));
      }
    }
  } finally {
    db.dispose();
  }
});

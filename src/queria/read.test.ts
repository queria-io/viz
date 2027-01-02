import { describe, expect, it, vi } from "vitest";
import { readRows } from "./read.js";

const query = vi.fn();
const db = { query };
const table = "main.prefectures";

function respond(rows: object[]) {
  query.mockResolvedValueOnce({ columns: Object.keys(rows[0] ?? {}), toArray: async () => rows });
}

describe("readRows", () => {
  it("projects quoted names and preserves codes and nulls", async () => {
    respond([{ id: "01", count: 12n }, { id: "02", count: null }]);
    expect(await readRows(db, table, ["id", "count"], 2))
      .toEqual([{ id: "01", count: 12 }, { id: "02", count: null }]);
    expect(query).toHaveBeenCalledWith('SELECT "id", "count" FROM "main.prefectures" LIMIT 3');
  });

  it("detects overflow instead of returning a truncated aggregate", async () => {
    respond([{ id: "01" }, { id: "02" }]);
    await expect(readRows(db, table, [], 1)).rejects.toThrow("maxRows");
    expect(query).toHaveBeenCalledWith('SELECT * FROM "main.prefectures" LIMIT 2');
  });

  it("never rounds unsafe integers", async () => {
    respond([{ id: 9007199254740993n }]);
    await expect(readRows(db, table, ["id"], 1)).rejects.toThrow("Unsafe integer");
  });

  it("rejects SQL fragments and invalid bounds before querying", async () => {
    query.mockClear();
    await expect(readRows(db, 'main.x"; --', [], 1)).rejects.toThrow("table name");
    await expect(readRows(db, table, ["sum(n)"], 1)).rejects.toThrow("column names");
    for (const limit of [0, -1, 1.5, Number.MAX_SAFE_INTEGER, Infinity])
      await expect(readRows(db, table, [], limit)).rejects.toThrow("maxRows");
    expect(query).not.toHaveBeenCalled();
  });
});

import { describe, expect, it } from "vitest";
import { datasetsIn, lit } from "./sql.js";

describe("datasetsIn", () => {
  it("finds datasets of three-part names", () => {
    expect(datasetsIn("SELECT * FROM e_stat.census.population p JOIN lg_code.main.cities c USING (code)")).toEqual([
      "e_stat",
      "lg_code",
    ]);
  });
  it("ignores names inside string literals and two-part names", () => {
    expect(datasetsIn("SELECT 'a.b.c' AS s, t.x FROM mlit.main.stations t")).toEqual(["mlit"]);
  });
  it("reads quoted parts of a name as DuckDB does", () => {
    expect(datasetsIn('SELECT * FROM "e_stat"."census"."population" JOIN mlit.transit."stations" USING (code)')).toEqual(["e_stat", "mlit"]);
    expect(datasetsIn('SELECT "人口" FROM e_stat.census."人口 2025"')).toEqual(["e_stat"]);
  });
  it("ignores comments and quoted names with dots in them", () => {
    expect(datasetsIn('SELECT x AS "a.b.c" -- d.e.f\nFROM /* g.h.i */ mlit.main.stations')).toEqual(["mlit"]);
  });
});

describe("lit", () => {
  it("escapes quotes", () => expect(lit("O'Hare")).toBe("'O''Hare'"));
});

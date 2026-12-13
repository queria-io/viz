import { describe, expect, it } from "vitest";
import { arrowGeometry } from "./arrow.js";
import { withinSql } from "./map.js";

describe("arrowGeometry", () => {
  it("draws a line that stops at the head, and the head's tip at the end", () => {
    const g = arrowGeometry(139.7, 35.7, 135.5, 34.7);
    const [line, head] = g?.geometries ?? [];
    expect(line.type).toBe("LineString");
    expect(head.type).toBe("Polygon");
    const tip = (head as GeoJSON.Polygon).coordinates[0][0];
    expect(tip[0]).toBeCloseTo(135.5, 9);
    expect(tip[1]).toBeCloseTo(34.7, 9);
    expect((line as GeoJSON.LineString).coordinates[0]).toEqual([expect.closeTo(139.7, 9), 35.7]);
  });

  it("bends to the left, so arrows both ways do not overlap", () => {
    const mid = (g: GeoJSON.GeometryCollection | null) => {
      const [line] = g?.geometries ?? [];
      return line?.type === "LineString" ? line.coordinates[10][1] : NaN;
    };
    expect(mid(arrowGeometry(139, 35, 140, 35))).toBeGreaterThan(35);
    expect(mid(arrowGeometry(140, 35, 139, 35))).toBeLessThan(35);
  });

  it("draws nothing for one point or missing values", () => {
    expect(arrowGeometry(139, 35, 139, 35)).toBeNull();
    expect(arrowGeometry(139, Number.NaN, 140, 35)).toBeNull();
  });
});

describe("withinSql", () => {
  it("compares the squared distance in meters", () => {
    expect(withinSql(["lat", "lng"], 35.6, 139.7, 500)).toMatch(/^power\(\("lng" - 139\.7\) \* [\d.]+, 2\) \+ power\(\("lat" - 35\.6\) \* 111320, 2\) <= 250000$/);
  });
});

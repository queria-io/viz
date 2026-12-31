import { expect, it } from "vitest";
import { insideSql, isInside, type Ring } from "./region.js";

// A "U": the notch between its arms is outside
const u: Ring = [[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3], [0, 0]];

it("tells the inside of a region with a notch", () => {
  expect(isInside(u, 0.5, 2)).toBe(true);
  expect(isInside(u, 1.5, 2)).toBe(false);
  expect(isInside(u, 2.5, 2)).toBe(true);
  expect(isInside(u, 1.5, 0.5)).toBe(true);
  expect(isInside(u, 4, 2)).toBe(false);
});

it("reads the same with the first point repeated or not", () => {
  expect(insideSql(["lat", "lng"], u)).toBe(insideSql(["lat", "lng"], u.slice(0, -1)));
});

it("writes the bounds and the sides, with the names quoted", () => {
  expect(insideSql(['la"t', "lng"], [[0, 0], [2, 0], [2, 1]])).toBe(
    `"la""t" BETWEEN 0 AND 1 AND "lng" BETWEEN 0 AND 2 AND (CASE WHEN "la""t" >= 0 AND "la""t" < 1 AND "lng" < 2 + ("la""t" - 0) * 0 THEN 1 ELSE 0 END + CASE WHEN "la""t" >= 0 AND "la""t" < 1 AND "lng" < 0 + ("la""t" - 0) * 2 THEN 1 ELSE 0 END) % 2 = 1`,
  );
});

it("holds no row in a line", () => {
  expect(insideSql(["lat", "lng"], [[0, 0], [1, 0]])).toBe("false");
});

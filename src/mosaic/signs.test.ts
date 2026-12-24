import { describe, expect, it } from "vitest";
import { colorParts, crossesZero, holdsColors, signedColors } from "./signs.js";

const dot = (fill: unknown) => ({ mark: "dot", data: { from: "d" }, x: "x", y: "y", fill });

describe("colorParts", () => {
  it("finds the columns the marks color by", () => {
    expect(colorParts({ plot: [dot("v"), { mark: "line", data: { from: "e" }, stroke: "w" }] })).toEqual([
      { from: "d", column: "v" },
      { from: "e", column: "w" },
    ]);
  });
  it("leaves a plot that sets its own colors", () => {
    expect(colorParts({ plot: [dot("v")], colorScheme: "reds" })).toEqual([]);
    expect(colorParts({ plot: [dot("v")], colorPivot: 10 })).toEqual([]);
  });
  it("leaves fills and strokes that are not columns", () => {
    expect(colorParts({ plot: [dot("none"), dot("#94a3b8"), dot("currentColor")] })).toEqual([]);
  });
});

describe("crossesZero", () => {
  it("is true only for numbers both below and above 0", () => {
    expect(crossesZero([{ lo: -3, hi: 5 }])).toBe(true);
    expect(crossesZero([{ lo: -3, hi: -1 }, { lo: 2, hi: 4 }])).toBe(true);
    expect(crossesZero([{ lo: 0, hi: 5 }])).toBe(false);
    expect(crossesZero([{ lo: "a", hi: "z" }])).toBe(false);
  });
});

describe("holdsColors", () => {
  it("holds when the smallest and largest value start as the same kind of color", () => {
    expect(holdsColors({ lo: "#3b82f6", hi: "#94a3b8" })).toBe(true);
    expect(holdsColors({ lo: "rgb(1,2,3)", hi: "rgb(9,9,9)" })).toBe(true);
    expect(holdsColors({ lo: "#3b82f6", hi: "rgb(9,9,9)" })).toBe(false);
    expect(holdsColors({ lo: "東京都", hi: "#3b82f6" })).toBe(false);
    expect(holdsColors({ lo: -1, hi: 1 })).toBe(false);
    expect(holdsColors({ lo: null, hi: null })).toBe(false);
  });
});

describe("signedColors", () => {
  it("draws colors written in the column as they are", async () => {
    expect(await signedColors({ plot: [dot("__color")] }, async () => ({ lo: "#3b82f6", hi: "#94a3b8" }))).toEqual({ plot: [dot("__color")], colorScale: "identity" });
  });
  it("makes the scale diverge around 0 when the values cross it", async () => {
    expect(await signedColors({ plot: [dot("v")] }, async () => ({ lo: -2, hi: 3 }))).toEqual({ plot: [dot("v")], colorScale: "diverging", colorPivot: 0 });
  });
  it("keeps the spec when they do not, or cannot be read", async () => {
    const spec = { plot: [dot("v")] };
    expect(await signedColors(spec, async () => ({ lo: 1, hi: 3 }))).toEqual(spec);
    expect(await signedColors({ plot: [dot("#94a3b8")] }, async () => ({ lo: -1, hi: 1 }))).toEqual({ plot: [dot("#94a3b8")] });
    expect(await signedColors(spec, async () => Promise.reject(new Error("no column")))).toEqual(spec);
  });
});

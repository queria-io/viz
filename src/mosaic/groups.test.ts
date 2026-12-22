import { describe, expect, it } from "vitest";
import { GROUPS } from "../render/look.js";
import { themeOf } from "../render/themes.js";
import { groupColors, groupedColors, mirroredAmounts } from "./groups.js";

const bar = { mark: "barX", data: { from: "t" }, x: "n", y: "age", fill: "sex" };

describe("groupColors", () => {
  it("gives names colors of their own, and steps of one thing light to dark", () => {
    expect(groupColors(["渋谷区", "港区"], themeOf(undefined, "light"))).toEqual([...GROUPS.light]);
    expect(groupColors(["0〜14歳", "15〜64歳", "65歳以上"], themeOf(undefined, "light"))).toEqual(["#c5d7fb", "#3460fb", "#0017c1"]);
  });
  it("leaves numbers, and more names than there are colors, to the scale", () => {
    expect(groupColors([1, 2], themeOf(undefined, "light"))).toBeUndefined();
    expect(groupColors([..."abcdefgh"], themeOf(undefined, "light"))).toBeUndefined();
  });
  it("keeps a spec whose names cannot be read, or that sets its colors", async () => {
    const own = { plot: [bar], colorRange: ["red", "blue"] };
    expect(await groupedColors(own, themeOf(undefined, "light"), async () => ["a"])).toBe(own);
    const spec = { plot: [bar] };
    expect(await groupedColors(spec, themeOf(undefined, "light"), () => Promise.reject(new Error("no answer")))).toBe(spec);
  });
});

describe("mirroredAmounts", () => {
  const sides = (rows: { lo: number; hi: number }[]) => mirroredAmounts({ plot: [bar] }, "ja", async () => rows);
  it("drops the sign when one group is below 0 and the other above it", async () => {
    expect(await sides([{ lo: -90, hi: -10 }, { lo: 12, hi: 80 }])).toMatchObject({ xTickFormat: "abs-ja-compact" });
  });
  it("keeps the sign of amounts that rise and fall", async () => {
    expect(await sides([{ lo: -90, hi: 10 }, { lo: 12, hi: 80 }])).toEqual({ plot: [bar] });
  });
});

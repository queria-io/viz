import { describe, expect, it } from "vitest";
import { withLook } from "../mosaic/theme.js";
import { GROUPS, ROLES } from "./look.js";
import { contrast, isTheme, THEME_NAMES, themeOf, type Theme } from "./themes.js";

const TONES = ["light", "dark"] as const;
const BRAND = ["#0b6e4f", "#ffe100", "#000000", "#ffffff", "#ff0000", "#000080", "#7f7f7f", "#00ffff", "#d2a400", "#3460FB"];

const check = (theme: Theme): void => {
  const { roles, groups } = theme;
  for (const on of ["main", "soft", "strong", "accent"] as const) expect(contrast(roles[on], roles[`on-${on}`]), `${on} ${roles[on]}`).toBeGreaterThanOrEqual(4.5);
  expect(contrast(roles.ink, roles.card)).toBeGreaterThanOrEqual(7);
  expect(contrast(roles.main, roles.card), `main ${roles.main}`).toBeGreaterThanOrEqual(3);
  expect(new Set(groups).size).toBe(groups.length);
  expect(groups[0]).toBe(roles.main);
};

describe("themeOf", () => {
  it("keeps the standard look without a theme, or with one it does not know", () => {
    expect(themeOf(undefined, "light")).toMatchObject({ roles: ROLES.light, groups: GROUPS.light });
    expect(themeOf("nope", "dark")).toEqual(themeOf(undefined, "dark"));
    expect([isTheme("nope"), isTheme("toString"), isTheme({ color: "red" }), isTheme({ color: "#0b6e4f" })]).toEqual([false, false, false, true]);
  });

  it.each(THEME_NAMES.flatMap((name) => TONES.map((tone) => [name, tone] as const)))("%s is readable on a %s page", (name, tone) => check(themeOf(name, tone)));

  it.each(BRAND.flatMap((color) => TONES.map((tone) => [color, tone] as const)))("a theme from %s is readable on a %s page", (color, tone) => check(themeOf({ color }, tone)));

  it("keeps a color that is readable as it is", () => {
    expect(themeOf({ color: "#0B6E4F" }, "light").roles.main).toBe("#0b6e4f");
    expect(themeOf({ color: "#ffe100" }, "light").roles.main).not.toBe("#ffe100");
  });
});

it("draws the panel and the grid of a theme behind the marks", () => {
  const spec = { plot: [{ mark: "barY", data: { from: "t" }, x: "a", y: "b" }] };
  const { plot, yGrid } = withLook(spec, { theme: themeOf("seaborn", "light") }) as { plot: { mark: string; fill?: string }[]; yGrid: boolean };
  expect(plot.map((m) => m.mark)).toEqual(["frame", "gridY", "barY"]);
  expect([plot[2].fill, yGrid]).toEqual(["#4c72b0", false]);
  const bare = withLook({ ...spec, xAxis: null, yAxis: null }, { theme: themeOf("seaborn", "light") }) as { plot: unknown[] };
  expect(bare.plot).toHaveLength(1);
});

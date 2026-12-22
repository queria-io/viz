// Themes: the colors of a document's charts and maps, for a light and a dark page. Marks take their colors by role
// (see ROLES), so a theme changes every chart that does not write colors of its own.
import { LAYER_COLORS, LINE_RAMP, type MapColors, mix, RAMP, RAMP_DARK, SERIES } from "../mosaic-map/palette.js";
import { GROUPS, ROLES, type Tone, TONES } from "./look.js";

/** A color for each role of ROLES */
export type Roles = Record<keyof (typeof ROLES)["light"], string>;

/** The colors of a theme on a light or a dark page. */
export type Theme = {
  tone: Tone;
  roles: Roles;
  /** Colors of groups, such as cities, in order */
  groups: readonly string[];
  /** Colors of numbers, from few to many */
  ramp: readonly string[];
  /** Colors of the maps */
  map: MapColors;
  /** The width of lines, in pixels */
  lineWidth: number;
  /** The background of the cards, when it is part of the theme */
  paper?: string;
  /** The background behind the marks of a plot */
  panel?: string;
  /** The color of the grid lines. By default, faint lines in the color of the axes. */
  grid?: string;
  /** The color of the selected tab and the sliders. By default the page's. */
  control?: string;
};

export const THEME_NAMES = ["digital", "queria", "colorblind", "seaborn", "fivethirtyeight"] as const;
export type ThemeName = (typeof THEME_NAMES)[number];
/** A theme by name, or one made from a color, such as the color of an organization. */
export type ThemeSetting = ThemeName | { color: string };

const HEX = /^#[0-9a-f]{6}$/i;
const DARK_INK = "#1a1a1a";

/** The luminance of a color, as WCAG defines it */
const luminance = (color: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** The contrast of two colors, from 1 to 21 */
export const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** White or dark text, whichever reads on the color (4.5:1) */
const inkOn = (color: string): string => ["#ffffff", DARK_INK].find((ink) => contrast(color, ink) >= 4.5) ?? "#000000";

/** The color, moved toward black or white only as far as it takes to stand out from the background. */
const readable = (color: string, background: string, least: number): string => {
  const toward = luminance(background) > 0.18 ? "#000000" : "#ffffff";
  const steps = Array.from({ length: 21 }, (_, i) => mix([color, toward], i / 20));
  return steps.find((c) => contrast(c, background) >= least) ?? toward;
};

type Colors = { main: string; accent: string; groups: readonly string[]; paper?: string };

const rolesOf = (tone: Tone, { main, accent, paper }: Colors): Roles => {
  const { ink, card, quiet, "on-quiet": onQuiet } = ROLES[tone];
  const under = paper ?? card;
  const soft = mix([under, main], tone === "light" ? 0.3 : 0.4);
  const strong = mix([main, tone === "light" ? "#000000" : "#ffffff"], tone === "light" ? 0.45 : 0.6);
  return {
    main, "on-main": inkOn(main),
    soft, "on-soft": inkOn(soft),
    strong, "on-strong": inkOn(strong),
    accent, "on-accent": inkOn(accent),
    quiet, "on-quiet": onQuiet,
    ink, card: under,
  };
};

const rampOf = (tone: Tone, main: string): string[] =>
  tone === "light"
    ? [mix(["#ffffff", main], 0.28), mix(["#ffffff", main], 0.5), mix(["#ffffff", main], 0.75), main, mix([main, "#000000"], 0.45)]
    : [mix(["#18181b", main], 0.4), mix(["#18181b", main], 0.7), main, mix([main, "#ffffff"], 0.4), mix([main, "#ffffff"], 0.8)];

const themeFrom = (tone: Tone, colors: Colors, rest: Partial<Theme> = {}): Theme => {
  const { main, groups, paper } = colors;
  const ramp = rest.ramp ?? rampOf(tone, main);
  const map = { series: groups, layers: groups, ramp, lines: [...LINE_RAMP.slice(0, 2), ...ramp.slice(2)] };
  return { tone, roles: rolesOf(tone, colors), groups, ramp, map, lineWidth: 2, control: main, ...(paper && { paper }), ...rest };
};

/** The look of a document that names no theme. */
const standard = (tone: Tone): Theme => {
  const ramp = tone === "dark" ? RAMP_DARK : RAMP;
  return { tone, roles: ROLES[tone], groups: GROUPS[tone], ramp, map: { series: SERIES, layers: LAYER_COLORS, ramp, lines: LINE_RAMP }, lineWidth: 2 };
};

const byTone = (light: Colors, dark: Colors, rest: Record<Tone, Partial<Theme>> = { light: {}, dark: {} }) => (tone: Tone): Theme =>
  themeFrom(tone, tone === "light" ? light : dark, rest[tone]);

const NAMED: Record<ThemeName, (tone: Tone) => Theme> = {
  // The blue of the Digital Agency Design System (Japan)
  digital: (tone) => {
    const { groups, roles, ramp } = standard(tone);
    return { ...themeFrom(tone, { main: roles.main, accent: roles.accent, groups }, { ramp }), roles };
  },
  queria: byTone(
    { main: TONES.light.accent, accent: "#e08a00", groups: [TONES.light.accent, "#e08a00", "#0f9d8f", "#d9487d", "#3f7fe0", "#5f8f2e", "#8a8a94"] },
    { main: TONES.dark.accent, accent: "#f5b84a", groups: [TONES.dark.accent, "#f5b84a", "#3cc4b4", "#f0799f", "#7ba9f5", "#a0cc6a", "#a1a1aa"] },
  ),
  // Okabe and Ito's colors, told apart with any color vision
  colorblind: byTone(
    { main: "#0072b2", accent: "#d55e00", groups: ["#0072b2", "#e69f00", "#009e73", "#cc79a7", "#56b4e9", "#d55e00", "#8a8a94"] },
    { main: "#56b4e9", accent: "#e69f00", groups: ["#56b4e9", "#e69f00", "#009e73", "#cc79a7", "#f0e442", "#d55e00", "#a1a1aa"] },
  ),
  // seaborn's "deep" colors on its "darkgrid"
  seaborn: byTone(
    { main: "#4c72b0", accent: "#dd8452", groups: ["#4c72b0", "#dd8452", "#55a868", "#c44e52", "#8172b3", "#937860", "#da8bc3"] },
    { main: "#7f9fd3", accent: "#e89a6c", groups: ["#7f9fd3", "#e89a6c", "#74c088", "#dc7478", "#a396d0", "#b59a80", "#e3a5d1"] },
    { light: { panel: "#eaeaf2", grid: "#ffffff" }, dark: { panel: "#383840", grid: "#50505a" } },
  ),
  // Matplotlib's "fivethirtyeight" style: thick lines on gray
  fivethirtyeight: byTone(
    { main: "#008fd5", accent: "#fc4f30", paper: "#f0f0f0", groups: ["#008fd5", "#fc4f30", "#e5ae38", "#6d904f", "#810f7c", "#8b8b8b"] },
    { main: "#30a9e6", accent: "#ff6c50", paper: "#303034", groups: ["#30a9e6", "#ff6c50", "#e5ae38", "#93b873", "#c46cc0", "#a1a1a1"] },
    { light: { grid: "#cbcbcb", lineWidth: 3.5 }, dark: { grid: "#55555c", lineWidth: 3.5 } },
  ),
};

const distance = (a: string, b: string): number =>
  Math.hypot(...[1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)));

/** A theme from one color. A color too pale or too dark for the page is moved until marks stand out from it (3:1). */
const colored = (color: string, tone: Tone): Theme => {
  const main = readable(color.toLowerCase(), ROLES[tone].card, tone === "light" ? 3 : 4);
  // The other groups are the standard ones that are not mistaken for the color.
  const others = GROUPS[tone].filter((c) => distance(c, main) > 90);
  const accent = [ROLES[tone].accent, GROUPS[tone][0]].find((c) => others.includes(c as (typeof others)[number])) ?? others[0];
  return themeFrom(tone, { main, accent, groups: [main, ...others].slice(0, 7) });
};

/** Whether a value names a theme or gives a color to make one from. */
export const isTheme = (v: unknown): v is ThemeSetting =>
  typeof v === "string" ? Object.hasOwn(NAMED, v) : typeof v === "object" && v !== null && "color" in v && typeof v.color === "string" && HEX.test(v.color);

/** The colors of a theme on a light or a dark page. Without a theme, or with one it does not know, the standard look. */
export const themeOf = (theme: unknown, tone: Tone): Theme =>
  !isTheme(theme) ? standard(tone) : typeof theme === "string" ? NAMED[theme](tone) : colored(theme.color, tone);

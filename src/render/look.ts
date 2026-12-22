// Queria's look shared by the documents and their images: colors for a light or dark page, and the page's font.
import { toneOf, type Tone } from "../mosaic-map/tone.js";

export { toneOf, type Tone };

/** Rows as objects */
export type Rows = readonly Record<string, unknown>[];

// base is the color of a single series; accent, the Queria purple, is kept for what the chart highlights.
export const TONES = {
  light: { fg: "#18181b", muted: "#6b6b76", border: "#e4e4e8", base: "#a1a1aa", accent: "#7846be" },
  dark: { fg: "#f4f4f5", muted: "#a1a1aa", border: "#2c2c31", base: "#71717a", accent: "#a985e6" },
} as const;

/**
 * Colors a spec names by their role, as "var(--queria-main)": each has one color for a light page and one for a dark
 * page. `on-` is the text drawn on the color.
 * - main: what the chart is about; soft and strong: parts of the same thing, such as age groups
 * - accent: what to look at next to the main color
 * - quiet: what the main color is compared with
 * - ink and card: text on a card, and the card itself, such as the outline of text drawn over marks
 */
export const ROLES = {
  light: {
    main: "#3460fb", "on-main": "#ffffff",
    soft: "#c5d7fb", "on-soft": "#1a1a1a",
    strong: "#0017c1", "on-strong": "#ffffff",
    accent: "#d2a400", "on-accent": "#1a1a1a",
    quiet: "#cccccc", "on-quiet": "#1a1a1a",
    ink: "#18181b", card: "#ffffff",
  },
  dark: {
    main: "#7096f8", "on-main": "#0b1020",
    soft: "#34456f", "on-soft": "#ffffff",
    strong: "#c5d7fb", "on-strong": "#0b1020",
    accent: "#f2c94c", "on-accent": "#1a1a1a",
    quiet: "#55555e", "on-quiet": "#ffffff",
    ink: "#f4f4f5", card: "#2b2b2f",
  },
} as const;

/** Colors of groups, such as cities, in order. The first is the main color. */
export const GROUPS = {
  light: ["#3460fb", "#d2a400", "#0f9d8f", "#d9487d", "#7c5cd6", "#5f8f2e", "#8a8a94"],
  dark: ["#7096f8", "#f2c94c", "#3cc4b4", "#f0799f", "#b094f2", "#a0cc6a", "#a1a1aa"],
} as const;

/** The page's font, unless it is the browser's default serif: pages that set no font get a sans-serif. */
export const fontOf = (family: string): string | undefined =>
  family === "" || /^("?times new roman"?|"?times"?|serif|-webkit-standard)$/i.test(family.split(",")[0].trim()) ? undefined : family;

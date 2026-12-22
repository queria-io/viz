import { describe, expect, it } from "vitest";
import { sizeOf, withFooter } from "./export.js";

const chart = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="279"><rect/></svg>';
const sources = [{ qualified_name: "queria/e_stat", title: "e-Stat <統計>", catalog_url: "", licenses: [{ id: "CC-BY-4.0", title: "CC BY 4.0" }] }];

describe("sizeOf", () => {
  it("reads the width and height of the root svg", () => {
    expect(sizeOf(chart)).toEqual([600, 279]);
  });
});

describe("withFooter", () => {
  it("names the sources under the chart with the logo", () => {
    const svg = withFooter(chart, sources, "light", "sans-serif");
    expect(sizeOf(svg)).toEqual([600, 315]);
    expect(svg).toContain("Source: e-Stat &lt;統計&gt; (CC BY 4.0)");
    expect(svg).toContain('fill="#ffffff"');
  });

  it("writes the word before the sources in the page's language", () => {
    expect(withFooter(chart, sources, "light", "sans-serif", { locale: "ja" })).toContain("出典: e-Stat");
    expect(withFooter(chart, sources, "light", "sans-serif", { locale: "en" })).toContain("Source: e-Stat");
  });

  it("squeezes a long line to fit", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ ...sources[0], title: `データセット${i}` }));
    expect(withFooter(chart, many, "dark", "sans-serif")).toContain('lengthAdjust="spacingAndGlyphs"');
  });
});

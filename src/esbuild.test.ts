import { build } from "esbuild";
import { expect, it } from "vitest";
import { featuresOf, specBundle } from "./esbuild.js";

const bar = { plot: [{ mark: "barY", data: [{ mark: "not-a-mark" }] }] };

it("combines nested plots, tabs, map blocks and inline values without traversing data", () => {
  const plan = featuresOf([
    bar,
    {
      title: ":value{from=totals value=n}",
      blocks: [
        { type: "spec", spec: { vconcat: [bar, { hconcat: [{ input: "menu" }, { map: [{ mark: "grid" }] }] }] } },
        { type: "spec", tab: "later", spec: { plot: [{ mark: "line" }, { select: "intervalX" }] } },
      ],
    },
  ]);
  expect(plan).toEqual({ marks: ["barY", "line"], inputs: ["menu", "queriaMap", "value"], fallback: [] });
  expect(featuresOf({ blocks: [{ type: "text", markdown: ":value[n]{from=t value=n}" }] }).inputs).toEqual(["value"]);
});

it("keeps the general viewer for unsupported marks and dynamic views", () => {
  for (const unknown of [
    { plot: [{ mark: "regressionY" }] },
    { plot: "$marks" },
    { input: "custom" },
    { hconcat: ["$child"] },
  ])
    expect(featuresOf([bar, unknown]).fallback.length).toBeGreaterThan(0);
});

async function compile(source?: Record<string, unknown>) {
  const result = await build({
    entryPoints: ["src/viewer.ts"],
    plugins: source ? [specBundle(source)] : [],
    write: false,
    bundle: true,
    minify: true,
    metafile: true,
    format: "iife",
    globalName: "viewer",
  });
  const output = Object.values(result.metafile.outputs)[0];
  const files = Object.entries(output.inputs)
    .filter(([, info]) => info.bytesInOutput)
    .map(([id]) => id);
  return { files, js: result.outputFiles[0].text, bytes: output.bytes };
}

it("removes unused extensions and Plot exports while preserving the fallback", async () => {
  const full = await compile();
  const slim = await compile(bar);
  expect(slim.bytes).toBeLessThan(full.bytes);
  expect(slim.files.some((id) => id.startsWith("queria-plot:"))).toBe(true);
  expect(full.files).toContain("src/mosaic/table.ts");
  expect(slim.files.join("\n")).not.toMatch(/mosaic\/(table|menu|slider|range|search|kpi)\.ts/);
  const table = await compile({ input: "table" });
  expect(table.files).toContain("src/mosaic/table.ts");
  const fallback = await compile({ plot: [{ mark: "unknown" }] });
  expect(fallback.js).toBe(full.js);
  // The guard runs before touching the mount point.
  const viewer = new Function(slim.js + ";return viewer")() as typeof import("./viewer.js");
  await expect(viewer.renderSpec({} as HTMLElement, { plot: [{ mark: "line" }] })).rejects.toThrow(
    "Rebuild the viewer to include line",
  );
}, 30000);

it("leaves Plot exports used by the host application alone", async () => {
  const result = await build({
    stdin: { contents: 'export { hexgrid } from "@observablehq/plot"', resolveDir: "." },
    bundle: true,
    write: false,
    format: "esm",
    plugins: [
      specBundle(bar),
      {
        name: "host-plot",
        setup(b) {
          b.onResolve({ filter: /^@observablehq\/plot$/ }, () => ({ path: "plot", namespace: "host" }));
          b.onLoad({ filter: /.*/, namespace: "host" }, () => ({ contents: "export const hexgrid = 42" }));
        },
      },
    ],
  });
  expect(result.outputFiles[0].text).toContain("hexgrid");
});

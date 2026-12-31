import { expect, it } from "vitest";
import { build } from "vite";

it.each(["viewer", "runtime"])("keeps data readers and map implementations out of every /%s chunk", async (entry) => {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      minify: false,
      lib: { entry: `src/${entry}.ts`, formats: ["es"] },
    },
  });
  const chunks = [result].flat().flatMap((bundle) => "output" in bundle ? bundle.output : []).filter((item) => item.type === "chunk");
  const modules = chunks.flatMap((chunk) => chunk.moduleIds.map((id) => id.replaceAll("\\", "/"))).join("\n");
  expect(modules.includes("mosaic-core")).toBe(entry === "viewer");
  expect(modules.includes("squirreling")).toBe(entry === "runtime");
  expect(modules).not.toMatch(/duckdb-wasm|@queria-io\/fdl|fdl-legacy|icebird|iceberg|parquet|\.wasm\b|maplibre-gl|@deck\.gl|terra-draw|mosaic-map\/map\./);
}, 30000);

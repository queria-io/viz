import { resolve, dirname } from "node:path";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import { build } from "vite";

async function modulesOf(entry: string) {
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
  return chunks.flatMap((chunk) => chunk.moduleIds.map((id) => id.replaceAll("\\", "/"))).join("\n");
}

it.each(["viewer", "runtime"])("keeps data readers and map implementations out of every /%s chunk", async (entry) => {
  const modules = await modulesOf(entry);
  expect(modules).not.toMatch(/src\/(queria[./]|boot\.|duckdb-query\.)/);
  expect(modules.includes("mosaic-core")).toBe(entry === "viewer");
  expect(modules.includes("squirreling")).toBe(entry === "runtime");
  expect(modules).not.toMatch(/duckdb-wasm|@queria-io\/fdl|fdl-legacy|icebird|iceberg|parquet|\.wasm\b|maplibre-gl|@deck\.gl|terra-draw|mosaic-map\/map\./);
}, 30000);

it("keeps the connection entry independent of the UI", async () => {
  const modules = await modulesOf("queria");
  expect(modules).toContain("duckdb-wasm");
  expect(modules).toContain("@queria-io/fdl");
  expect(modules).not.toMatch(/mosaic-|vgplot|maplibre-gl|@deck\.gl|terra-draw|squirreling|\/react\//);
}, 30000);

// Unlike a bundler, also follow type-only imports and re-exports.
it.each(["viewer", "runtime"])("keeps /%s types independent of the service client", (entry) => {
  const seen = new Set<string>();
  function visit(file: string) {
    if (seen.has(file)) return;
    seen.add(file);
    expect(file.replaceAll("\\", "/")).not.toMatch(/src\/(queria[./]|client\.|boot\.|duckdb-query\.)/);
    const { importedFiles } = ts.preProcessFile(readFileSync(file, "utf8"), true, true);
    for (const { fileName } of importedFiles) {
      expect(fileName).not.toMatch(/^(@queria-io\/fdl|@duckdb\/duckdb-wasm)/);
      if (fileName.startsWith(".")) visit(resolve(dirname(file), fileName.replace(/\.js$/, ".ts")));
    }
  }
  visit(resolve("src", entry + ".ts"));
});

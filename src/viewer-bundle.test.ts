import { expect, it } from "vitest";
import { build } from "vite";

it("keeps database and map implementations out of every viewer chunk", async () => {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      minify: false,
      lib: { entry: "src/viewer.ts", formats: ["es"] },
    },
  });
  const chunks = [result].flat().flatMap((bundle) => "output" in bundle ? bundle.output : []).filter((item) => item.type === "chunk");
  const modules = chunks.flatMap((chunk) => chunk.moduleIds).join("\n");
  expect(modules).toContain("mosaic-core");
  expect(modules).not.toMatch(/duckdb-wasm|@queria-io\/fdl|hyparquet|maplibre-gl|@deck\.gl|terra-draw|mosaic-map\/map\./);
}, 30000);

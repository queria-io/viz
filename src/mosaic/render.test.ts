// @vitest-environment jsdom
import { expect, it } from "vitest";
import type { Connector } from "@uwdata/mosaic-core";
import * as renderer from "./plot-api.js";
import { startDoc } from "./render.js";

it("shows in the blocks that read them why the data cannot be made", async () => {
  const fail = new Error("Table with name prefs does not exist");
  const connector = { query: (req: { sql: string }) => (/CREATE/i.test(req.sql) ? Promise.reject(fail) : Promise.resolve()) } as unknown as Connector;
  const errors: unknown[] = [];
  const app = startDoc({ top: { type: "table", query: "SELECT * FROM prefs" } }, {}, { renderer, connector, schema: "q_t", tone: "light", font: "sans-serif", onError: (e) => errors.push(e) });
  const reads = document.createElement("div");
  const none = document.createElement("div");
  await app.draw([
    { el: reads, spec: { input: "table", from: "top" } },
    { el: none, spec: { plot: [{ mark: "dot", data: [{ x: 1, y: 1 }], x: "x", y: "y" }] } },
  ]);
  expect(reads.querySelector(".queria-error")?.textContent).toContain("prefs");
  expect(none.querySelector(".queria-error")).toBeNull();
  expect(errors).toEqual([fail]);
});

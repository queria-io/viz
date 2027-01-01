// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import type { ArrowQueryRequest, ExecQueryRequest } from "@uwdata/mosaic-core";
import { renderDoc, type Doc } from "./doc.js";
import { tableAnswers, tablePage } from "./table.js";
import { tableView } from "./table-view.js";

const plots = vi.hoisted(() => vi.fn());
vi.mock("./plot-api.js", async (original) => {
  plots();
  return original();
});

const spec = { input: "table", from: "items", height: 400, virtualRows: true, columns: ["n"] };
const doc: Doc = {
  layout: "flow",
  data: { items: { type: "table", view: true, query: "SELECT * FROM source" } },
  blocks: [{ id: "result", type: "spec", spec }],
};

it("replays and sorts a virtual table without loading the plot compiler", async () => {
  const el = document.createElement("div");
  const columns = [{ name: "n", type: "INTEGER" }];
  const recorded = { versions: {}, answers: tableAnswers("items", columns, [{ n: 7 }, { n: 4 }]) };
  const queries: string[] = [];
  function query(req: ExecQueryRequest): Promise<void>;
  function query(req: ArrowQueryRequest): Promise<Uint8Array>;
  async function query(req: ArrowQueryRequest | ExecQueryRequest): Promise<Uint8Array | void> {
    queries.push(req.sql);
    if (req.type === "arrow") return tablePage(columns, [{ n: 4 }, { n: 7 }]);
  }
  const view = await renderDoc(el, doc, { recorded, connector: { query } });
  await view.settled();
  const cells = () => [...el.querySelectorAll("td")].map((x) => x.textContent);
  expect(cells()).toEqual(["7", "4"]);
  expect(queries).toEqual([]);
  el.querySelector("th")?.click();
  await vi.waitFor(() => expect(cells()).toEqual(["4", "7"]));
  expect(queries).toEqual([
    'CREATE OR REPLACE VIEW "items" AS SELECT * FROM source',
    'SELECT "n" FROM "items" ORDER BY "n" LIMIT 100 OFFSET 0',
  ]);
  expect(plots).not.toHaveBeenCalled();
  view.finalize();
  expect(el.childElementCount).toBe(0);
});

it("leaves parameter references, custom table options and multi-view documents to Mosaic", () => {
  expect(tableView(doc, [spec])).toBeDefined();
  expect(tableView(doc, [{ ...spec, columns: ["$a"] }])).toBeUndefined();
  expect(tableView(doc, [{ ...spec, format: {} }])).toBeUndefined();
  expect(tableView(doc, [spec, spec])).toBeUndefined();
  expect(tableView({ ...doc, params: { p: 1 } }, [spec])).toBeUndefined();
});

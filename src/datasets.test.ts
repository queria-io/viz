// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { renderSpec, type DatasetSpec } from "./datasets.js";
import { selections, state } from "./interactions.js";

const connect = vi.hoisted(() => vi.fn());
vi.mock("fdl-modern", () => ({ connect }));

const pin = {
  name: "codes", url: "https://data.queria.io/datasets/sample/codes/",
  id: "codes-id", version: "1.0.0", hash: "sha256:test", commit: "01a2d42e-da88-7652-a99d-307ad3cdb89c",
};
const model = `
datasets:
  - name: sales
    source: {kind: table, identifier: [main, sales]}
    fields: [{name: sku, expression: {sql: sku}}]
  - name: items
    source: {kind: table, identifier: [codes, main, items]}
    fields: [{name: code, expression: {sql: code}}]
relationships:
  - {from: sales, to: items, from_columns: [sku], to_columns: [code], cardinality: ManyToOne}
`;
const spec: DatasetSpec = {
  data: {
    sales: { dataset: "sample/orders@2.0.0", table: "main.sales" },
    stock: { dataset: "sample/codes", table: "main.stock" },
  },
  params: { pick: { select: "single" } },
  vconcat: [
    { plot: [{ mark: "barX", data: { from: "sales" }, x: { sum: "units" }, y: "sku" }, { select: "toggleY", as: "$pick" }] },
    { plot: [{ mark: "barX", data: { from: "stock", filterBy: "$pick" }, x: { sum: "qty" }, y: "product" }] },
  ],
};

const names = [{ code: "01", title: "Tea" }, { code: "02", title: "Coffee" }];
const query = vi.fn(async (sql: string) => {
  const rows = sql.includes("main.items") ? names : sql.includes("main.sales")
    ? [{ sku: "01", units: 1 }, { sku: "01", units: 3 }, { sku: "02", units: 2 }]
    : [{ product: "01", qty: 2 }, { product: "02", qty: 1 }];
  return { columns: Object.keys(rows[0]), toArray: () => rows };
});
const table = (name: string, columns: string[], schema = {}) => ({
  name, type: "table", schema: { fields: columns.map(name => ({ name })), ...schema },
});
function mockPackage(name: string, legacy = false) {
  const catalogUrl = name + "/rest/" + pin.commit;
  return {
    ...pin, catalogUrl, query,
    dependencies: async () => ({ codes: pin }),
    resource: () => ({ text: async () => model }),
    describe: async () => name === "sample/orders" ? {
      ...(legacy && { "fdl:dependencies": [pin] }),
      resources: [table("main.sales", ["sku", "units", "unused"]), { name: "shop.ossie.yaml", bytes: model.length }],
    } : {
      resources: [
        table("main.stock", ["product", "qty"], {
          foreignKeys: [{ fields: ["product"], reference: { resource: "main.items", fields: ["code"] } }],
        }),
        { ...table("main.items", ["code", "title"], { primaryKey: ["code"] }), "queria:register": { column: "code", label: "title" } },
      ],
    },
  };
}
beforeEach(() => {
  query.mockClear();
  connect.mockReset().mockImplementation((name: string) => mockPackage(name));
});

for (const legacy of [false, true]) {
  it("links differently named keys via a pinned register, legacy=" + legacy, async () => {
    connect.mockImplementation((name: string) => mockPackage(name, legacy));
    const el = document.createElement("div");
    const view = await renderSpec(el, spec, { extensions: [] });
    const ticks = () => [...el.querySelectorAll('[aria-label="y-axis tick label"]')].map(g =>
      [...g.querySelectorAll("text")].map(t => t.textContent));
    try {
      await view.settled();
      expect(connect).toHaveBeenCalledWith("sample/orders", { version: "2.0.0" });
      expect(connect).toHaveBeenCalledWith("sample/codes", { version: pin.commit });
      expect(query.mock.calls.filter(([sql]) => sql.includes("main.items"))).toHaveLength(1);
      expect(query.mock.calls.flat().join(" ")).not.toContain("unused");
      expect(ticks()).toEqual([["Tea", "Coffee"], ["Tea", "Coffee"]]);
      await selections(view).select("pick", { sku: "01" });
      expect(ticks()[1]).toEqual(["Tea"]);
      const snapshot = state(view).snapshot();
      expect(JSON.stringify(snapshot)).toContain('"01"');
      await selections(view).clear();
      expect(ticks()[1]).toHaveLength(2);
      await state(view).restore(snapshot);
      expect(ticks()[1]).toEqual(["Tea"]);
    } finally { view.finalize(); }
    expect(el.childElementCount).toBe(0);
  });
}
it("does not follow arbitrary dependency URLs", async () => {
  connect.mockImplementation((name: string) => ({
    ...mockPackage(name), dependencies: async () => ({ codes: { ...pin, url: "https://example.org/other/" } }),
  }));
  await expect(renderSpec(document.createElement("div"), spec)).rejects.toThrow(/public Queria dependency/);
  expect(connect).toHaveBeenCalledTimes(2);
});
it("rejects a changed manifest instead of linking the wrong edition", async () => {
  connect.mockImplementation((name: string) => ({ ...mockPackage(name), hash: "different" }));
  await expect(renderSpec(document.createElement("div"), spec)).rejects.toThrow(/pin mismatch/);
});

it("links the referenced level of a shared classification across fresh renders", async () => {
  const expanded = model
    .replace("fields: [{name: sku", "fields: [{name: category, expression: {sql: category}}, {name: sku")
    .concat("  - {from: sales, to: items, from_columns: [category], to_columns: [code]}\n");
  connect.mockImplementation((name: string) => ({
    ...mockPackage(name),
    resource: () => ({ text: async () => expanded }),
    query: async (sql: string) => sql.includes("main.sales")
      ? { columns: ["category", "sku", "units"], toArray: () => [
        { category: "02", sku: "01", units: 1 }, { category: "01", sku: "02", units: 2 },
      ] }
      : query(sql),
  }));
  const source = {
    ...spec,
    data: { ...spec.data, sales: { dataset: "sample/orders", table: "main.sales", select: ["category", "sku", "units"] } },
  };
  const el = document.createElement("div");
  const mount = () => renderSpec(el, source, { extensions: [] });
  const first = await mount();
  let saved: string;
  try {
    await first.settled();
    await selections(first).select("pick", { sku: "01" });
    saved = JSON.stringify(state(first).snapshot());
  } finally { first.finalize(); }
  const next = await mount();
  try {
    await next.settled();
    await state(next).restore(JSON.parse(saved));
    const axis = el.querySelectorAll('[aria-label="y-axis tick label"]')[1];
    expect(axis.textContent).toBe("Tea");
    expect(state(next).snapshot()).toEqual(JSON.parse(saved));
  } finally { next.finalize(); }
  await expect(renderSpec(el, {
    data: { sales: source.data.sales },
    plot: [{ mark: "barX", data: { from: "sales" }, x: { sum: "units" }, y: "sku", fill: "category" }],
  })).rejects.toThrow(/Multiple keys/);
});

for (const target of ["sku", "other"]) {
  it(`keeps an unrelated ${target} axis unchanged on select and restore, even without any edges`, async () => {
    const el = document.createElement("div");
    const view = await renderSpec(el, {
      data: {
        sales: [{ sku: "01" }, { sku: "02" }],
        stock: [{ [target]: "01" }, { [target]: "02" }],
      },
      params: { pick: { select: "single" } },
      vconcat: [
        { plot: [{ mark: "barX", data: { from: "sales" }, y: "sku", x: { count: "sku" } }, { select: "toggleY", as: "$pick" }] },
        { plot: [{ mark: "barX", data: { from: "stock", filterBy: "$pick" }, y: target, x: { count: target } }] },
        { plot: [{ mark: "barX", data: { from: "sales", filterBy: "$pick" }, y: "sku", x: { count: "sku" } }] },
      ],
    });
    const counts = () => [...el.querySelectorAll('g[aria-label="bar"]')].map(g => g.querySelectorAll("rect").length);
    try {
      await view.settled();
      expect(counts()).toEqual([2, 2, 2]);
      await selections(view).select("pick", { sku: "01" });
      expect(counts()).toEqual([2, 2, 1]);
      const snapshot = state(view).snapshot();
      await selections(view).clear();
      expect(counts()).toEqual([2, 2, 2]);
      await state(view).restore(snapshot);
      expect(counts()).toEqual([2, 2, 1]);
    } finally { view.finalize(); }
  });
}

it("explains missing references and unmatched rows without exposing raw values", async () => {
  connect.mockImplementation((name: string) => ({
    ...mockPackage(name),
    resource: () => ({ text: async () => "datasets: []" }),
    query: (sql: string) => sql.includes("main.items")
      ? { columns: ["code", "title"], toArray: () => names.slice(0, 1) }
      : query(sql),
  }));
  const el = document.createElement("div");
  const view = await renderSpec(el, {
    ...spec, data: { ...spec.data, sales: { dataset: "sample/orders", table: "main.sales", where: { unused: "X" } } },
  });
  try {
    await view.settled();
    expect(query.mock.calls.flat().some(s => s.includes(`FROM "main.sales" WHERE "unused" = 'X'`))).toBe(true);
    expect(view.diagnostics.sales.labels).toContainEqual({ column: "sku", reason: "no-reference" });
    expect(view.diagnostics.stock.labels).toContainEqual({ column: "product", reason: "unmatched-codes", unmatched: 1 });
    await selections(view).select("pick", { sku: "01" });
    expect(el.querySelectorAll('[aria-label="y-axis tick label"]')[1].textContent).toBe("Tea02");
  } finally { view.finalize(); }
});

it("rejects unknown filter columns before reading the data", async () => {
  await expect(renderSpec(document.createElement("div"), {
    ...spec, data: { sales: { dataset: "sample/orders", table: "main.sales", where: { typo: "01" } } },
  })).rejects.toThrow(/Unknown filter column/);
  expect(query).not.toHaveBeenCalled();
});

it("reports a target without a valid register and keeps its raw codes", async () => {
  connect.mockImplementation((name: string) => {
    const pkg = mockPackage(name);
    return {
      ...pkg,
      describe: async () => {
        const manifest = await pkg.describe();
        for (const r of manifest.resources) Reflect.deleteProperty(r, "queria:register");
        return manifest;
      },
    };
  });
  const el = document.createElement("div");
  const view = await renderSpec(el, spec);
  try {
    await view.settled();
    expect(view.diagnostics.sales.labels).toContainEqual({ column: "sku", reason: "invalid-register" });
    await selections(view).select("pick", { sku: "01" });
    expect(el.querySelectorAll('[aria-label="y-axis tick label"]')[1].textContent).toBe("0102");
  } finally { view.finalize(); }
});

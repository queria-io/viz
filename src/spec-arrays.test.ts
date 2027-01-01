// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { renderSpec, type Spec } from "./spec.js";
import { renderSpec as viewer } from "./viewer.js";
import { viewerConnection } from "./runtime.js";
import { relations, selections, state } from "./interactions.js";

const dots: Spec = { plot: [{ mark: "dot", data: { from: "points" }, x: "x", y: "y" }] };
const rows = [{ x: 1, y: 2 }, { x: 3, y: 4.5 }];

for (const render of [renderSpec, viewer]) {
  it(`draws named arrays with ${render === viewer ? "viewer" : "spec"}`, async () => {
    const el = document.createElement("div");
    const db = viewerConnection();
    const release = vi.spyOn(db, "releaseSchema");
    const view = await render(el, { ...dots, data: { points: rows } }, { connection: db });
    try {
      await view.settled();
      expect(el.querySelectorAll('g[aria-label="dot"] circle')).toHaveLength(2);
    } finally {
      view.finalize();
      db.dispose();
    }
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("reports an empty named array before drawing", async () => {
    const connection = viewerConnection();
    try {
      await expect(render(document.createElement("div"), { ...dots, data: { points: [] } }, { connection }))
        .rejects.toThrow(/empty array "points"/);
    } finally {
      connection.dispose();
    }
  });
}

it("links two row arrays with different keys and keeps separate mounts isolated", async () => {
  const connection = viewerConnection();
  const release = vi.spyOn(connection, "releaseSchema");
  const spec: Spec = {
    data: {
      regions: [{ code: "East", n: 2 }, { code: "West", n: 1 }],
      orders: [{ area: "East", store: "A", n: 42 }, { area: "East", store: "B", n: 35 }, { area: "West", store: "C", n: 31 }],
    },
    params: { region: { select: "single" } },
    vconcat: [
      { plot: [{ mark: "barY", data: { from: "regions" }, x: "code", y: "n" }, { select: "toggleX", as: "$region" }] },
      { plot: [{ mark: "barY", data: { from: "orders", filterBy: "$region" }, x: "store", y: "n" }] },
    ],
  };
  const options = { connection, extensions: [relations([{ from: "orders", to: "regions", on: { area: "code" } }])] };
  const el = document.createElement("div");
  const view = await renderSpec(el, spec, options);
  const count = () => el.querySelectorAll('g[aria-label="bar"]')[1].querySelectorAll("rect").length;
  try {
    await view.settled();
    expect(count()).toBe(3);
    const other = await renderSpec(document.createElement("div"), {
      ...dots, data: { points: rows, orders: [{ area: "East", store: "D", n: 0 }] },
    }, { connection });
    await other.settled();
    other.finalize();
    await selections(view).select("region", { code: "East" });
    expect(count()).toBe(2);
    const saved = JSON.parse(JSON.stringify(state(view).snapshot()));
    await selections(view).clear();
    expect(count()).toBe(3);
    await state(view).restore(saved);
    expect(count()).toBe(2);
  } finally {
    view.finalize();
    connection.dispose();
  }
  expect(new Set(release.mock.calls.map(([name]) => name)).size).toBe(2);
});

it("transfers quoted strings, booleans and sparse rows as Arrow data", async () => {
  const connection = viewerConnection();
  const arrow = vi.spyOn(connection, "arrow");
  const title = "O'Brien; SELECT '字'";
  const points = [{ x: 1, y: 3, title, ok: false }, { x: 2, y: 4, title: null, other: true }];
  const view = await viewer(document.createElement("div"), { ...dots, data: { points } }, { connection });
  try {
    await view.settled();
    expect(await view.query("SELECT title, ok, other FROM points ORDER BY x")).toEqual([
      { title, ok: false, other: null }, { title: null, ok: null, other: true },
    ]);
    expect(arrow.mock.calls.every(([sql]) => !sql.includes(title))).toBe(true);
  } finally {
    view.finalize();
    connection.dispose();
  }
});

it("rejects ambiguous options, missing loaders and mixed types", async () => {
  const db = viewerConnection();
  const el = document.createElement("div");
  const spec = { ...dots, data: { points: rows } };
  try {
    await expect(renderSpec(el, spec, { connection: db, connector: { query: vi.fn() } })).rejects.toThrow(/not both/);
    await expect(renderSpec(el, spec, { connection: { arrow: db.arrow } })).rejects.toThrow(/loadTable/);
    await expect(renderSpec(el, { ...dots, data: { points: [...rows, { x: "A" }] } }, { connection: db }))
      .rejects.toThrow(/Mixed types at points/);
    expect(el.children).toHaveLength(0);
  } finally { db.dispose(); }
});

for (const render of [renderSpec, viewer]) {
  it("does not report a completed plot when the mark query failed", async () => {
    const db = viewerConnection();
    const connection = { ...db, arrow: async (sql: string, opts?: {schema?: string}) => {
      if (/^SELECT/.test(sql)) throw Error("Cannot read points");
      return db.arrow(sql, opts);
    } };
    const view = await render(document.createElement("div"), { ...dots, data: { points: rows } }, { connection });
    try {
      await expect(view.settled()).rejects.toThrow(/Cannot read points/);
    } finally {
      view.finalize();
      db.dispose();
    }
  });
}

it("leaves an explicitly supplied schema available and reuses a table from it", async () => {
  const connection = viewerConnection();
  const release = vi.spyOn(connection, "releaseSchema");
  const options = { connection, preagg: { schema: "q_test" } };
  const first = await renderSpec(document.createElement("div"), { ...dots, data: { points: rows } }, options);
  await first.settled();
  first.finalize();
  const el = document.createElement("div");
  const next = await renderSpec(el, dots, options);
  try {
    await next.settled();
    expect(el.querySelectorAll('g[aria-label="dot"] circle')).toHaveLength(2);
    expect(release).not.toHaveBeenCalled();
  } finally {
    next.finalize();
    connection.dispose();
  }
});

it("records and replays the array even when its original connection is gone", async () => {
  const connection = viewerConnection();
  const spec = { ...dots, data: { points: rows } };
  const view = await viewer(document.createElement("div"), spec, { connection, record: true });
  const recorded = await view.recorded();
  view.finalize();
  connection.dispose();
  expect(recorded.tables?.points).toBeTruthy();
  const el = document.createElement("div");
  const second = viewerConnection();
  const replay = await viewer(el, spec, { recorded, connection: second });
  try {
    await replay.settled();
    expect(el.querySelectorAll('g[aria-label="dot"] circle')).toHaveLength(2);
    expect(await replay.query("SELECT x FROM points ORDER BY x")).toEqual([{ x: 1 }, { x: 3 }]);
  } finally {
    replay.finalize();
    second.dispose();
  }
});

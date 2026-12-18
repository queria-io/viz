// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { tableFromArrays, tableToIPC } from "@uwdata/flechette";
import { isSelection, type Connector } from "@uwdata/mosaic-core";
import { renderDoc } from "./doc.js";

it("reads title and description through the same coordinator as text blocks", async () => {
  const el = document.createElement("div");
  const onMetadata = vi.fn();
  const query = async ({ type, sql }: { type: string; sql: string }) => {
    if (type === "exec") return;
    return tableToIPC(tableFromArrays({ value: sql.includes("town") ? ["<b>桜堤二丁目</b>"] : [1394000] }), { format: "stream" });
  };
  const view = await renderDoc(el, {
    title: ":value{from=t value=town}の人口",
    description: ":value{from=t value=n unit=人}",
    blocks: [{ type: "text", id: "a", markdown: ":value{from=t value=town}" }],
  }, { onMetadata, locale: "ja", connector: { query } as Connector });
  try {
    await view.settled();
    expect(onMetadata).toHaveBeenCalledWith({ title: "<b>桜堤二丁目</b>の人口", description: "139.4万人" });
    expect(el.textContent).toBe("<b>桜堤二丁目</b>");
    expect(el.querySelector("b")).toBeNull();
  } finally {
    view.finalize();
  }
});

it("does not query metadata unless requested", async () => {
  const view = await renderDoc(document.createElement("div"), { title: ":value{from=t value=n}", blocks: [] });
  await view.settled();
  view.finalize();
});

it("updates the title on parameter changes", async () => {
  const onMetadata = vi.fn();
  const query = async ({ type, sql }: { type: string; sql: string }) => {
    if (type === "exec") return;
    return tableToIPC(tableFromArrays({ value: sql.includes("2030") ? ["新"] : ["旧"] }), { format: "stream" });
  };
  const view = await renderDoc(document.createElement("div"), {
    title: ':value[地域]{from=t sql="first(town) filter (where year = $year)"}',
    params: { year: 2025 },
    blocks: [],
  }, { onMetadata, connector: { query } as Connector });
  try {
    await view.settled();
    expect(onMetadata).toHaveBeenLastCalledWith({ title: "旧", description: "" });
    const year = view.params.get("year");
    if (!year || isSelection(year)) throw new Error("missing year");
    await year.update(2030);
    await view.settled();
    expect(onMetadata).toHaveBeenLastCalledWith({ title: "新", description: "" });
  } finally {
    view.finalize();
  }
});

it("uses fallback text without leaking query errors into metadata", async () => {
  const onMetadata = vi.fn();
  const query = async () => { throw new Error("internal query details"); };
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const view = await renderDoc(document.createElement("div"), {
    title: ":value[地域]{from=t value=name}",
    description: ":value{from=t}",
    blocks: [],
  }, { onMetadata, connector: { query } as Connector });
  try {
    await view.settled();
    expect(onMetadata).toHaveBeenCalledWith({ title: "地域", description: "–" });
  } finally {
    view.finalize();
    error.mockRestore();
  }
});

// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { RenderDocOptions } from "../mosaic/doc.js";
import { Doc } from "./Doc.js";
import { QueriaProvider } from "./query.js";

const { drawn } = vi.hoisted(() => ({ drawn: [] as unknown[] }));

vi.mock("../mosaic/doc.js", () => ({
  renderDoc: async (_el: HTMLElement, _doc: unknown, options: RenderDocOptions) => {
    drawn.push(options.defaultTheme);
    return { finalize: () => undefined };
  },
}));

it("draws again when the default theme changes, and not for an equal one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const show = (color: string) =>
    act(async () => root.render(createElement(QueriaProvider, { datasets: [], children: createElement(Doc, { doc: { blocks: [] }, defaultTheme: { color } }) })));
  await show("#0b6e4f");
  await show("#0b6e4f");
  await show("#3460fb");
  expect(drawn).toEqual([{ color: "#0b6e4f" }, { color: "#3460fb" }]);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { exportDashboard, mountDashboard, connectDashboard } from "./embed.js";
import type { Doc } from "./viewer.js";

const options = {
  moduleUrl: "https://static.example/embed.js",
  frameUrl: "https://charts.example/chart.html?t=1&x=2",
  parentOrigin: "https://app.example",
};
const doc: Doc = {
  title: '</title><script>alert("hello")</script>',
  params: { region: { select: "single" } },
  blocks: [{ type: "spec", id: "dots", spec: { plot: [{ mark: "dot", data: [{ x: 1 }], x: "x" }] } }],
};

it("freezes the current selection and only enables parent control in the frame", async () => {
  const view = await mountDashboard(document.createElement("main"), { doc });
  await view.select("region", { code: "01" });
  const output = exportDashboard(view, options);
  await view.clear();
  const html = new DOMParser().parseFromString(output.html, "text/html");
  expect(html.title).toBe(doc.title);
  expect(html.scripts.length).toBe(1);
  expect(html.scripts[0].textContent).toContain(options.parentOrigin);
  expect(output.javascript).not.toContain(options.parentOrigin);
  expect(output.javascript).not.toContain("</script>");
  expect(output.javascript).toContain("01");
  const page = new DOMParser().parseFromString(output.iframe, "text/html");
  expect(page.querySelector("iframe")?.src).toBe(options.frameUrl);
  expect(page.scripts.length).toBe(0);
  view.finalize();
});

it("requires a complete record and excludes unused rows from other tables and prior answers", () => {
  const snapshot = (): Doc => ({ ...doc, data: { sales: { type: "table", query: "select * from sales" } } });
  const recorded = { tables: { sales: "YWJj", unrelated: "private" }, versions: {}, answers: { q: "private" } };
  expect(() => exportDashboard({ snapshot }, options)).toThrow("sales");
  const { html, javascript } = exportDashboard({ snapshot }, { ...options, recorded });
  for (const text of [html, javascript]) {
    expect(text).toContain("YWJj");
    expect(text).not.toContain("private");
  }
});

it("rejects unsafe addresses and unsupported nested maps before copying", () => {
  for (const patch of [{ parentOrigin: "*" }, { parentOrigin: "https://app.example/foo" },
    { frameUrl: "javascript:alert(1)" }, { moduleUrl: "https://user@a.example/x" }]) {
    expect(() => exportDashboard({ snapshot: () => doc }, { ...options, ...patch })).toThrow();
  }
  expect(() => exportDashboard({ snapshot: () => ({
    blocks: [{ id: "map", type: "spec", spec: { vconcat: [{ map: [] }] } }],
  }) }, options)).toThrow("map renderer");
});

it("uses a dedicated port, sends only parameters for restore and rejects outstanding calls on close", async () => {
  const frame = document.createElement("iframe");
  frame.src = options.frameUrl;
  document.body.append(frame);
  const target = frame.contentWindow!;
  let peer: MessagePort;
  const send = vi.spyOn(target, "postMessage").mockImplementation((...args: unknown[]) => {
    expect(args[1]).toBe("https://charts.example");
    peer = (args[2] as MessagePort[])[0];
    peer.onmessage = ({ data }) => {
      if (data.method === "restore") peer.postMessage({ id: data.id, result: data.args });
      if (data.method === "close") peer.close();
    };
    peer.postMessage({ ready: true });
  });
  const client = await connectDashboard(frame);
  expect(await client.restore(doc)).toEqual([{ params: doc.params }]);
  const pending = client.snapshot();
  client.close();
  await expect(pending).rejects.toThrow("closed");
  await expect(client.clear()).rejects.toThrow("closed");
  send.mockRestore();
  frame.remove();
});

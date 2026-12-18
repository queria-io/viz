// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { inspectSpec } from "./image.js";
import { inspectLabels } from "./inspect.js";

afterEach(() => document.body.replaceChildren());

function figure(labels: string[]) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  document.body.append(svg);
  svg.getBoundingClientRect = () => new DOMRect(40, 80, 200, 100);
  const nodes = labels.map((value) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", "text");
    node.textContent = value;
    node.getBoundingClientRect = () => new DOMRect(50, 90, 25, 12);
    svg.append(node);
    return node;
  });
  return { svg, nodes };
}

it("reports the intersection and distinguishes repeated text without changing the drawing", () => {
  const { svg, nodes } = figure(["42", "42"]);
  nodes[1].getBoundingClientRect = () => new DOMRect(70, 92, 20, 12);
  const before = svg.outerHTML;
  expect(inspectLabels(svg)).toMatchObject({
    checked: 2, truncated: false,
    issues: [{ kind: "overlap", width: 5, height: 10,
      a: { index: 0, text: "42", x: 10, y: 10 }, b: { index: 1, text: "42" } }],
  });
  expect(svg.outerHTML).toBe(before);
});

it("ignores whitespace, hidden nodes, and at most a pixel along either axis", () => {
  const { svg, nodes } = figure(["A", "B", " ", "hidden", "transparent"]);
  nodes[1].getBoundingClientRect = () => new DOMRect(74, 90, 167, 12);
  nodes[3].style.visibility = "hidden";
  nodes[4].style.opacity = "0";
  expect(inspectLabels(svg)).toMatchObject({ checked: 2, issues: [] });
});

it("measures against a clipped inner panel inside a larger frame", () => {
  const { svg, nodes } = figure(["left", "right"]);
  const root = document.createElement("div");
  document.body.append(root);
  root.append(svg);
  root.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  svg.style.overflow = "hidden";
  nodes[0].getBoundingClientRect = () => new DOMRect(30, 77, 25, 12);
  nodes[1].getBoundingClientRect = () => new DOMRect(222, 178, 25, 12);
  expect(inspectLabels(root).issues).toMatchObject([
    { kind: "overflow", left: 10, top: 3, bottom: 0, right: 0 },
    { kind: "overflow", left: 0, top: 0, bottom: 10, right: 7 },
  ]);
  svg.style.overflow = "visible";
  expect(inspectLabels(root).issues).toEqual([]);
});

it("limits dense results and marks partial reports", () => {
  const { svg } = figure(Array(16).fill("x"));
  const report = inspectLabels(svg);
  expect(report.issues).toHaveLength(100);
  expect(report.truncated).toBe(true);
});

it("does not report success without layout and cleans up the temporary plot", async () => {
  await expect(inspectSpec({ plot: [{ mark: "dot", data: [{ n: 1 }], x: "n" }] })).rejects.toThrow(/layout/);
  expect(document.body.children).toHaveLength(0);
});

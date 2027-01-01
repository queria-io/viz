// @vitest-environment jsdom
import { expect, it } from "vitest";
import { thinLabels } from "./thin.js";

it("fits 47 prefecture ticks above and below 480px and restores them on resize", () => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  let width = 600;
  svg.getBoundingClientRect = () => new DOMRect(0, 0, width, 200);
  const group = (name: string, vertical = false) => {
    const g = document.createElementNS(svg.namespaceURI!, "g");
    g.setAttribute("aria-label", name);
    svg.append(g);
    return Array.from({ length: 47 }, (_, i) => {
      const t = document.createElementNS("http://www.w3.org/2000/svg", "text");
      t.textContent = String(i + 1).padStart(2, "0");
      t.getBoundingClientRect = () => t.style.display === "none" ? new DOMRect()
        : vertical ? new DOMRect(0, i * 8, 16, 14) : new DOMRect(i * width / 47, 0, 16, 14);
      g.append(t);
      return t;
    });
  };
  const x = group("x-axis tick label");
  const y = group("y-axis tick label", true);
  const marks = group("text");
  const visible = (el: SVGTextElement) => el.style.display !== "none";
  marks[0].style.display = "none";
  for (width of [600, 375, 480, 1200]) {
    thinLabels(svg);
    const ticks = x.filter(visible);
    expect(ticks.at(-1)?.textContent).toBe("47");
    expect(ticks.length).toBeGreaterThan(1);
    expect(ticks.every((t, i) => !i || ticks[i - 1].getBoundingClientRect().right + 3 <= t.getBoundingClientRect().left)).toBe(true);
    expect(y.filter(visible)).toHaveLength(16);
    if (width >= 480) expect(marks.filter(visible)).toHaveLength(46);
  }
  expect(x.filter(visible)).toHaveLength(47);
});

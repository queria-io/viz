// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { focusOnClick, markClickable } from "./focus.js";

const plotOf = (interactors: unknown[] = []) => {
  const element = document.createElement("div");
  element.innerHTML = '<svg><g aria-label="bar"><rect/><rect/></g><g aria-label="bar"><rect/></g><g aria-label="text"><text>1</text></g></svg>';
  const plot = { element, interactors };
  focusOnClick(plot);
  markClickable(plot);
  const bars = [...element.querySelectorAll<SVGElement>("rect")];
  const click = (el: Element | null) => (el?.dispatchEvent(new MouseEvent("click", { bubbles: true })), bars.map((b) => b.style.opacity));
  return { element, bars, click };
};

describe("focusOnClick", () => {
  it("fades the other bars, moves to the next one, and brings them back on a second click", () => {
    const { bars, click } = plotOf();
    expect(click(bars[0])).toEqual(["", "0.35", "0.35"]);
    expect(click(bars[2])).toEqual(["0.35", "0.35", ""]);
    expect(click(bars[2])).toEqual(["", "", ""]);
  });
  it("brings them back on a click beside the bars", () => {
    const { element, bars, click } = plotOf();
    click(bars[0]);
    expect(click(element.querySelector("svg"))).toEqual(["", "", ""]);
  });
  it("leaves the clicks to the spec's own interactors", () => {
    const { bars, click } = plotOf([{}]);
    expect(click(bars[0])).toEqual(["", "", ""]);
    expect(bars[0].style.cursor).toBe("");
  });
  it("does not select the numbers, and lets clicks through them", () => {
    const { element, bars } = plotOf();
    expect([element.style.userSelect, element.style.cursor, bars[0].style.cursor]).toEqual(["none", "default", "pointer"]);
    expect(element.querySelector<SVGElement>('g[aria-label="text"]')?.style.pointerEvents).toBe("none");
  });
  it("writes the automatic numbers on a faded bar in the ink of the page", () => {
    const { element, bars, click } = plotOf();
    element.querySelector("svg")?.insertAdjacentHTML("beforeend", '<g aria-label="value label"><text fill="#ffffff">2</text></g>');
    const label = element.querySelector<SVGElement>('g[aria-label="value label"] text');
    click(bars[0]);
    expect(label?.style.fill).not.toBe("");
    click(bars[0]);
    expect(label?.style.fill).toBe("");
  });
});

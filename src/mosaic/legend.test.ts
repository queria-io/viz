// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { cornerRect, emptyCorner, placePlotLegends } from "./legend.js";

const area = { left: 0, top: 0, right: 400, bottom: 200 };
const size = { width: 100, height: 20 };

describe("emptyCorner", () => {
  it("takes the top right corner when nothing is drawn there", () => {
    expect(emptyCorner(area, size, [], [{ x: 10, y: 190 }])).toBe("top-right");
  });
  it("takes the next corner when a mark is in the way", () => {
    expect(emptyCorner(area, size, [{ left: 350, top: 10, right: 360, bottom: 20 }], [])).toBe("top-left");
    expect(emptyCorner(area, size, [], [{ x: 380, y: 10 }, { x: 20, y: 10 }])).toBe("bottom-right");
  });
  it("gives null when every corner has marks or the legend does not fit", () => {
    const points = [{ x: 380, y: 10 }, { x: 20, y: 10 }, { x: 380, y: 190 }, { x: 20, y: 190 }];
    expect(emptyCorner(area, size, [], points)).toBeNull();
    expect(emptyCorner(area, { width: 395, height: 20 }, [], [])).toBeNull();
  });
});

describe("cornerRect", () => {
  it("keeps the legend inside the area", () => {
    expect(cornerRect(area, size, "bottom-right")).toEqual({ left: 296, top: 176, right: 396, bottom: 196 });
  });
});

describe("placePlotLegends", () => {
  it("takes away a legend Plot did not draw and keeps the others", async () => {
    const root = document.createElement("div");
    root.innerHTML = '<div class="plot"><svg></svg><div class="legend">undefined</div><div class="legend"><span>A</span></div></div>';
    const element = root.querySelector<HTMLElement>(".plot")!;
    const legends = [...root.querySelectorAll<HTMLElement>(".legend")].map((el) => ({ legend: { element: el } }));
    const plot = { element, legends, render: async () => {}, getAttribute: () => undefined };
    Object.assign(element, { value: plot });
    placePlotLegends(root);
    await plot.render();
    expect(root.textContent).toBe("A");
  });
});

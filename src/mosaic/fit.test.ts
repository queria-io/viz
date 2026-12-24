import { describe, expect, it } from "vitest";
import { fittedMargins, inTwoLines, spillMargins, takenEdges } from "./fit.js";

describe("fittedMargins", () => {
  const figure = { left: 100, right: 740 };
  const margins = { left: 40, right: 20 };
  it("keeps the margins that hold the labels", () => {
    expect(fittedMargins(figure, [{ left: 105, right: 136 }], margins)).toBeNull();
  });
  it("widens the left margin by what the widest label spills over", () => {
    expect(fittedMargins(figure, [{ left: 90, right: 136 }, { left: 80.5, right: 136 }], margins)).toEqual({ left: 64, right: 20 });
  });
  it("widens the right margin for labels of an axis on the right", () => {
    expect(fittedMargins(figure, [{ left: 700, right: 750 }], margins)).toEqual({ left: 40, right: 34 });
  });
  it("starts the labels past the name of the axis turned on its side", () => {
    const taken = takenEdges(figure, [{ left: 100, right: 114, top: 50, bottom: 110 }]);
    expect(taken).toEqual({ left: 18, right: 0 });
    expect(fittedMargins(figure, [{ left: 105, right: 136 }], margins, taken)).toEqual({ left: 57, right: 20 });
  });
  it("takes no room for a name written across, as the y label above a number axis is", () => {
    expect(takenEdges(figure, [{ left: 100, right: 160, top: 0, bottom: 14 }])).toEqual({ left: 0, right: 0 });
  });
});

describe("spillMargins", () => {
  const figure = { left: 0, right: 640, top: 0, bottom: 240 };
  const margins = { left: 40, right: 20, bottom: 40 };
  const name = { left: 100, right: 140, top: 200, bottom: 230 };
  it("keeps the margins for texts and names inside the figure", () => {
    expect(spillMargins(figure, [{ left: 600, right: 640 }], [name], margins)).toEqual(margins);
  });
  it("makes room for the value past the longest bar, and for names turned under the axis", () => {
    expect(spillMargins(figure, [{ left: 630, right: 652 }], [{ ...name, bottom: 249.5 }], margins)).toEqual({ left: 40, right: 36, bottom: 54 });
  });
  it("leaves most of the figure to the marks, and does not grow at every draw", () => {
    const wide = spillMargins(figure, [{ left: -900, right: 100 }], [], margins);
    expect(wide).toEqual({ left: 214, right: 20, bottom: 40 });
    expect(spillMargins(figure, [{ left: -900, right: 100 }], [], wide)).toEqual(wide);
  });
});

it("breaks a long label into two lines at a mark, or in the middle when it has none", () => {
  expect(inTwoLines("笹塚・幡ヶ谷・初台・本町")).toEqual(["笹塚・幡ヶ谷・", "初台・本町"]);
  expect(inTwoLines("New South Wales")).toEqual(["New South", "Wales"]);
  expect(inTwoLines("東京都特別区部")).toEqual(["東京都", "特別区部"]);
});

// @vitest-environment jsdom
import { expect, test } from "vitest";
import { foldLegend } from "./map.js";

const legend = (): HTMLElement => {
  const box = document.createElement("div");
  box.append(Object.assign(document.createElement("div"), { textContent: "Population" }));
  return box;
};

test("a folded legend shows its sections once its title is pressed", () => {
  const box = legend();
  const toggled: boolean[] = [];
  foldLegend(box, "Legend", false, (open) => toggled.push(open));
  const [button, body] = [...box.children] as HTMLElement[];
  expect(body.style.display).toBe("none");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  button.click();
  expect(body.style.display).toBe("flex");
  expect(body.textContent).toBe("Population");
  expect(toggled).toEqual([true]);
});

test("a legend that was open stays open when it is drawn again", () => {
  const box = legend();
  foldLegend(box, "Legend", true, () => undefined);
  expect((box.children[1] as HTMLElement).style.display).toBe("flex");
});

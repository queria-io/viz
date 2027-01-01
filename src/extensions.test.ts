// @vitest-environment jsdom
import { expect, it } from "vitest";
import { autoMargins, labels, numberFormats, theme } from "./extensions.js";
import { renderSpec, type Spec } from "./spec.js";

const bar: Spec = {
  plot: [{ mark: "barY", data: [{ x: "A", y: 120000 }], x: "x", y: "y", fill: "#234567" }],
};

it("uses the same format for labels in nested views regardless of extension order", async () => {
  const spec: Spec = { plotDefaults: { yTickFormat: "ja-compact" }, vconcat: [{ hconcat: [bar, bar] }] };
  const original = JSON.stringify(spec);
  const extensions = [numberFormats("ja-JP"), labels(), theme("digital"), autoMargins()];
  for (const order of [extensions, [...extensions].reverse()]) {
    const el = document.createElement("div");
    const view = await renderSpec(el, spec, { extensions: order });
    try {
      await view.settled();
      const values = el.querySelectorAll('[aria-label="value label"] text');
      expect([...values].map((v) => v.textContent)).toEqual(["12万", "12万"]);
      expect(el.innerHTML).toContain("#234567");
      expect(JSON.stringify(spec)).toBe(original);
    } finally {
      view.finalize();
    }
  }
});

it("restores the original render method and leaves labels off with margins alone", async () => {
  const el = document.createElement("div");
  const view = await renderSpec(el, bar, { extensions: [autoMargins()] });
  await view.settled();
  const plot = el.querySelector("div.plot") as HTMLElement & { value: { render: unknown } };
  const wrapped = plot.value.render;
  expect(el.querySelector('[aria-label="value label"]')).toBeNull();
  view.finalize();
  expect(plot.value.render).not.toBe(wrapped);
});

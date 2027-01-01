// @vitest-environment jsdom
import { expect, it } from "vitest";
import { compose } from "./mosaic/extensions.js";
import { tooltipOf } from "./mosaic/tooltip.js";
import { autoMargins, axes, fitWidth, highlightLabels, labels, legends, markOrder, numberFormats, table, theme, tooltips } from "./extensions.js";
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

it("fits only a single unsized plot and honors explicit defaults", () => {
  const host = document.createElement("div");
  Object.defineProperty(host, "clientWidth", { value: 910 });
  const apply = (s: Spec) => compose(s, [fitWidth()], host).spec;
  expect(apply(bar)).toMatchObject({ width: 910 });
  expect(apply({ ...bar, width: 440 })).toMatchObject({ width: 440 });
  expect(apply({ ...bar, plotDefaults: { width: 330 } })).toMatchObject({ width: 330 });
  expect(apply({ hconcat: [bar, bar] })).toEqual({ hconcat: [bar, bar] });
});

it("keeps axis, ordering and legend choices independent", () => {
  const host = document.createElement("div");
  host.lang = "ja";
  const spec = { plot: [{ mark: "lineY", data: [], x: "year", y: "value", stroke: "city" }] } satisfies Spec;
  const apply = (extensions: Parameters<typeof compose>[1]) => compose(spec, extensions, host).spec;
  expect(apply([axes()])).toMatchObject({ xLabel: null, marginTop: 34, xTickFormat: expect.any(Function), plot: spec.plot });
  expect(apply([legends()])).toMatchObject({ colorLabel: "city", plot: [...spec.plot, { legend: "color" }] });
  expect(apply([markOrder()])).toMatchObject({ plot: [{ sort: { channel: "x" } }] });
  const explicit: Spec = { ...spec, xLabel: "Year", marginBottom: 72, plot: [{ ...spec.plot[0], tip: false }, { legend: "color" }] };
  const opts = [axes(), legends(), tooltips()];
  expect(compose(explicit, opts, host).spec).toMatchObject({
    xLabel: "Year", marginBottom: 72, plot: [{ tip: false }, { legend: "color" }],
  });
});

it("mounts tips and plot hooks once and releases them on finalize", async () => {
  const el = document.createElement("div");
  const extensions = [axes(), fitWidth(), tooltips(), legends(), markOrder(), table(), highlightLabels(), autoMargins(), theme(), labels(), numberFormats()];
  for (const order of [extensions, [...extensions].reverse()]) {
    const view = await renderSpec(el, bar, { extensions: [...order, tooltips()] });
    await view.settled();
    const plot = el.querySelector("div.plot") as HTMLElement & { value: { render: unknown } };
    const wrapped = plot.value.render;
    expect(tooltipOf(plot)).toBeDefined();
    expect(el.querySelectorAll('[aria-label="bar"] rect')).toHaveLength(1);
    view.finalize();
    expect(tooltipOf(plot)).toBeUndefined();
    expect(plot.value.render).not.toBe(wrapped);
  }
});

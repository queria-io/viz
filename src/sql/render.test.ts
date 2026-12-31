// @vitest-environment jsdom
import { clausePoints, type Selection } from "@uwdata/mosaic-core";
import { it, expect } from "vitest";
import { renderDoc } from "../viewer.js";
import { viewerConnection } from "../runtime.js";

it("viewer updates a related KPI after selecting a bar and restores it when cleared", async () => {
  const errors: unknown[] = [];
  const connection = viewerConnection();
  const el = document.createElement("div");
  const view = await renderDoc(
    el,
    {
      data: {
        areas: { type: "table", query: "SELECT * FROM (VALUES (1,'North'), (2,'South')) AS v(id,region)" },
        towns: { type: "table", query: "SELECT * FROM (VALUES (1,10),(1,20),(2,40)) AS v(area,n)" },
      },
      relations: [{ from: "towns", to: "areas", on: { area: "id" } }],
      blocks: [
        {
          id: "region",
          type: "spec",
          spec: { plot: [{ mark: "barX", data: { from: "areas" }, x: { count: null }, y: "region" }] },
        },
        { id: "total", type: "spec", spec: { input: "kpi", from: "towns", value: { sum: "n" } } },
      ],
    },
    { connection, onError: (e) => errors.push(e) },
  );
  try {
    await view.settled();
    expect(errors).toEqual([]);
    expect(el.textContent).toContain("70");
    const link = view.params.get("link_areas") as Selection;
    link.update(clausePoints(["region"], [["North"]], { source: { reset: () => undefined } }));
    await expect.poll(() => el.textContent).toContain("30");
    el.querySelector<HTMLButtonElement>(".queria-selected-chip")!.click();
    await expect.poll(() => el.textContent).toContain("70");
    expect(errors).toEqual([]);
  } finally {
    view.finalize();
    connection.dispose();
  }
});

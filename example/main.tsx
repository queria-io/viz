import "maplibre-gl/dist/maplibre-gl.css";
import { createRoot } from "react-dom/client";
import "../src/elements/define.js";
import type { Doc as DocValue } from "../src/mosaic/doc.js";
import { Doc, QueriaProvider } from "../src/react/index.js";

const tokyo = `
SELECT area_code AS lg_code, any_value(value) AS population FROM e_stat.social_demographic_statistics.population_and_households_by_city_annual
WHERE area_code LIKE '13%' AND area_code < '13300' AND area_code <> '13100' AND year = 2020 AND item_code = 'A1101' AND value IS NOT NULL
GROUP BY area_code`;

const sql = `
SELECT year, any_value(value) AS population FROM e_stat.social_demographic_statistics.population_and_households_by_city_annual
WHERE area_code = '13224' AND item_code = 'A1101' AND value IS NOT NULL
GROUP BY year ORDER BY year`;

const doc: DocValue = {
  data: { pop: { type: "table", query: tokyo } },
  blocks: [{ id: "b1", type: "spec", spec: { map: [{ mark: "area", data: { from: "pop" }, area: "city", code: "lg_code", fill: "population" }] } }],
};

createRoot(document.getElementById("root")!).render(
  <QueriaProvider datasets={["queria/e_stat"]}>
    <Doc doc={{ version: 3, layout: "flow", data: { pop: { type: "table", query: sql } }, blocks: [{ id: "t", type: "spec", spec: { input: "table", from: "pop", height: 300 } }] }} />
    <Doc doc={doc} />
  </QueriaProvider>,
);

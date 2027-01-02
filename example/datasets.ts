import { renderSpec } from "@queria-io/viz/datasets";

// Click a prefecture to filter the number of companies by the same code.
export function mount(element: HTMLElement) {
  return renderSpec(element, {
    data: {
      cities: { dataset: "queria/lg_code", table: "main.mart_lg_code" },
      companies: { dataset: "queria/company_profile", table: "profile.company_indicators_by_city" },
    },
    params: { region: { select: "single" } },
    vconcat: [
      {
        height: 1100,
        plot: [
          { mark: "barX", data: { from: "cities" }, y: "pref_code", x: { count: "pref_code" } },
          { select: "toggleY", as: "$region" },
        ],
      },
      {
        height: 1100,
        plot: [
          {
            mark: "barX",
            data: { from: "companies", filterBy: "$region" },
            y: "prefecture_code",
            x: { sum: "company_count" },
          },
        ],
      },
    ],
  });
}

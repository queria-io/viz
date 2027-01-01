// Only public Plot names that map directly from a Mosaic mark. Other marks
// may emit several different Plot marks, so keep the entire renderer for them.
const direct = new Set([
  "barX",
  "barY",
  "line",
  "lineX",
  "lineY",
  "area",
  "areaX",
  "areaY",
  "dot",
  "dotX",
  "dotY",
  "text",
  "textX",
  "textY",
  "link",
  "arrow",
  "rect",
  "rectX",
  "rectY",
  "ruleX",
  "ruleY",
  "tickX",
  "tickY",
  "cell",
  "cellX",
  "cellY",
  "gridX",
  "gridY",
  "frame",
  "axisX",
  "axisY",
]);

export const extensions = ["table", "kpi", "value", "menu", "search", "range", "slider"] as const;

type Spec = Record<string, unknown> | import("@uwdata/mosaic-spec").Spec;
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

export type Features = {
  marks: string[];
  inputs: string[];
  /** Nonempty when a document requires the general viewer. */
  fallback: string[];
};

/** Accept a Mosaic spec, a Queria document or a set of them sharing one viewer. */
export function featuresOf(source: Spec | readonly Spec[]): Features {
  const marks = new Set<string>(),
    inputs = new Set<string>(),
    fallback = new Set<string>();
  function text(value: unknown) {
    if (typeof value === "string" && /:value[\[{]/.test(value)) inputs.add("value");
  }
  function view(s: unknown) {
    if (!object(s)) return fallback.add("dynamic view");
    if (Array.isArray(s.map)) inputs.add("queriaMap");
    if (s.input !== undefined) {
      if (typeof s.input === "string" && (s.input === "queriaMap" || extensions.some((k) => k === s.input)))
        inputs.add(s.input);
      else fallback.add("unknown input");
    }
    if (Array.isArray(s.plot)) {
      for (const part of s.plot) {
        if (object(part) && typeof part.mark === "string") {
          if (direct.has(part.mark)) marks.add(part.mark);
          else fallback.add("mark: " + part.mark);
        } else if (!object(part) || !("select" in part || "legend" in part)) fallback.add("dynamic mark");
      }
    } else if (s.plot !== undefined) fallback.add("dynamic plot");
    for (const layout of [s.hconcat, s.vconcat]) {
      if (Array.isArray(layout)) layout.forEach(view);
      else if (layout !== undefined) fallback.add("dynamic layout");
    }
    if (!["map", "plot", "input", "hconcat", "vconcat"].some((k) => k in s)) fallback.add("unknown view");
  }
  for (const doc of Array.isArray(source) ? source : [source]) {
    if (!object(doc)) throw Error("Expected a document or spec");
    if (!Array.isArray(doc.blocks)) {
      view(doc);
      continue;
    }
    text(doc.title);
    text(doc.description);
    for (const block of doc.blocks) {
      if (!object(block)) {
        fallback.add("dynamic block");
        continue;
      }
      text(block.title);
      text(block.description);
      if (block.type === "spec") view(block.spec);
      else if (block.type === "text") text(block.markdown);
      else if (block.type !== "image") fallback.add("unknown block");
    }
  }
  return { marks: [...marks].sort(), inputs: [...inputs].sort(), fallback: [...fallback].sort() };
}

declare const __QUERIA_VIZ_PLAN__: Features | undefined;
export function checkFeatures(doc: Spec) {
  if (typeof __QUERIA_VIZ_PLAN__ === "undefined") return;
  const current = featuresOf(doc);
  const missing = [
    ...current.fallback,
    ...current.marks.filter((k) => !__QUERIA_VIZ_PLAN__!.marks.includes(k)),
    ...current.inputs.filter((k) => !__QUERIA_VIZ_PLAN__!.inputs.includes(k)),
  ];
  if (missing.length) throw Error("Rebuild the viewer to include " + missing.join(", "));
}

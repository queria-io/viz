import type { Answers } from "./connector.js";
export { NoAnswerError, arrowConnector as queriaConnector, recordingConnector, replayConnector, type Answers, type Recorded, type TableConnection } from "./connector.js";
export { renderDoc, renderSpec } from "./with-map.js";
export { isNarrow, ROW_HEIGHT, type Doc, type DocBlock, type Place, type RenderDocOptions, type RenderedDoc } from "./doc.js";
export { FORMATS, formatOf, type FormatName } from "./theme.js";
export type { ComputeData, ComputeFn, ComputeTable } from "./compute.js";
export type { SearchFn } from "../mosaic-map/map.js";
export { inspectSpec, specPng, specSvg, type SpecImageOptions } from "./image.js";
export type { TableOptions } from "./table.js";

type TableModule = typeof import("./table.js");
// Mosaic's inputs and the Arrow writer load on first use, so pages that only run SQL do not load them.
/** The answers to a table input's first queries from rows at hand (see table.ts). Loads Mosaic on first use. */
export const tableAnswers = async (...args: Parameters<TableModule["tableAnswers"]>): Promise<Answers> =>
  (await import("./table.js")).tableAnswers(...args);
export type { KpiOptions } from "./kpi.js";
export { splitTextValues, textValues, type TextValue, type ValueOptions, type ValueSpec } from "./value.js";
export { inspectLabels, type LabelBox, type LabelIssue, type LabelReport } from "./inspect.js";
export type { DocControls, PointValues } from "./controls.js";

/** Encode one page as Arrow IPC without the initial column descriptions. */
export const tablePage = async (...args: Parameters<TableModule["tablePage"]>): Promise<Uint8Array> =>
  (await import("./table.js")).tablePage(...args);

/** Load the table encoder and document renderer together, without querying data or loading Plot. */
export async function preloadTable(): Promise<void> {
  await Promise.all([import("./table.js"), import("./render.js")]);
}

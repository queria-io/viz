/** Render with a supplied connection, recorded answers or inline rows. Maps are opt-in. */
export { renderDoc, renderSpec, type Doc, type DocBlock, type RenderDocOptions, type RenderedDoc } from "./mosaic/doc.js";
export type { ArrowConnection } from "./connection.js";
export type { Answers, Recorded, TableConnection } from "./mosaic/connector.js";
export type { Relation } from "./mosaic/relations.js";
export type { DocControls, PointValues } from "./mosaic/controls.js";

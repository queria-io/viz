/** Render with a supplied connection, recorded answers or inline rows. Maps are opt-in. */
export { renderDoc, renderSpec, type Doc, type DocBlock, type RenderDocOptions, type RenderedDoc } from "./mosaic/doc.js";
export type { Answers, Recorded } from "./mosaic/connector.js";
export type { Relation } from "./mosaic/relations.js";
export { preaggregateDoc } from "./mosaic/preaggregate.js";

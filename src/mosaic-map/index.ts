// The map of a Mosaic spec, drawn with MapLibre and deck.gl. It depends on Mosaic, MapLibre and deck.gl only: it knows
// nothing of Queria's catalog. Register it as a vgplot extension:
// createAPIContext({ coordinator, extensions: { queriaMap: (o) => queriaMap(coordinator, ctx, o) } })
export { queriaMap, mapOf, circle, withinSql, type MapContext, type MapInteractor, type MapMark, type MapOptions, type SearchFn } from "./map.js";
export { insideSql, isInside, type Ring } from "./region.js";
export type { DrawTool } from "./draw.js";
export { BASEMAPS, MAP_STYLES, mapStyleUrl, type AddedMapLayer, type Basemap } from "./layers.js";
export type { Tone } from "./tone.js";
export { PALETTES, type MapColors, type Palette } from "./palette.js";
export { mapSvg, legendSvg } from "./image.js";

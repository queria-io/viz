# @queria-io/viz

Query and visualize [Queria](https://queria.io/) open data in the browser. SQL runs in DuckDB WASM, charts and maps are drawn with Mosaic, and the sources and licenses of the datasets are shown under each chart.

This package is in 0.x. Breaking changes can happen in any release until 1.0.

## A Mosaic chart from a public Queria table

Use `@queria-io/viz/datasets` for public FDL v2 packages. The only new data definition
is `{ dataset, table }`. Use Mosaic marks, aggregates and selections as usual.

```ts
import { renderSpec } from "@queria-io/viz/datasets"

const view = await renderSpec(document.getElementById("chart")!, {
  data: {
    companies: { dataset: "queria/company_profile", table: "profile.company_indicators_by_city" }
  },
  height: 1100,
  plot: [
    { mark: "barX", data: { from: "companies" }, y: "prefecture_code", x: { sum: "company_count" } }
  ]
})
await view.settled()
console.log(view.commits) // resolved commit for each data name
// Call view.finalize() when removing the chart.
```

[Link two tables](example/datasets.ts) with a Mosaic selection and `filterBy`.
The example connects `pref_code` to `prefecture_code` via the same pinned register.
The renderer follows single-column foreign keys and simple Ossie field references,
including references to pinned Queria packages. It formats direct x/y fields using
the register's string labels. Explicit tick formats take precedence. Unknown codes
keep their original value. Filtering and snapshots use the codes. Use
`selections(view)` and `state(view)` from `@queria-io/viz/interactions` as with
`/spec`. If multiple projected columns refer to one register (for example, two levels
of an industry classification), reference just one of them in the marks for that
data name. Use separate data names or an explicit `relations(...)` extension
when the key is ambiguous. Explicit relations replace inferred links.

In `/datasets`, a selection can filter its own source. Across sources it must
have a path through a shared, pinned register or a declared relation. Matching
column names alone do not establish a relationship. For API-only selections
on multiple tables, specify the origin with `relations(edges, { pick: "cities" })`.
The standalone `/spec` entry retains Mosaic's normal selection behavior.

### Restricting input and inspecting labels

```ts
const view = await renderSpec(element, {
  data: {
    prices: {
      dataset: "queria/reinfolib",
      table: "real_estate.land_prices",
      where: { year: 2025, use_category: "住宅地", prefecture_code: ["13", "27"] }
    }
  },
  plot: [{ mark: "barX", data: { from: "prices" }, y: "prefecture_code", x: { count: "prefecture_code" } }]
})
console.log(view.diagnostics.prices.rows)
console.table(view.diagnostics.prices.labels)
```

Use strings for codes with leading zeros. `where` accepts equality or a nonempty
list of allowed values per column. Conditions are combined with AND in the FDL
query, before `maxRows`. Filter columns need not be projected. Scale domains
and interactive selections do not restrict the input. The number of rows passed
to the viewer can decrease even when FDL must still read the same Parquet files.

Each projected column has a diagnostic. `no-reference` means no supported
single-column reference was found (normal for measures). `invalid-register`
means the target does not declare the referenced key as both its register key
and sole primary key. `unmatched-codes` counts non-null rows without a matching
label in `unmatched`. `resolved` means all non-null codes have names available.
These describe the data, independent of custom tick formats. Failed reads and
invalid dependency pins still reject the render.

- Use `owner/name@version` or `owner/name@commit` to pin a release. By default the
  latest available FDL release is resolved once per dataset name and render.
- Direct field names and aggregate operands determine the projected columns.
  For expressions, specify `select: ["column", ...]` on the table. Use trusted
  specifications only. Dataset URLs, private tokens and legacy catalogs are unsupported.
- The browser loads the projected rows before Mosaic aggregates them with
  `viewerConnection()`. Budget for the unaggregated data. Set `{ maxRows: 50000 }`
  as the third argument to limit rows per source (default 2,000,000). Registers
  are limited to 10,000 rows. Excess rows cause an error, never a partial sum.
  Named array restrictions apply, including nonempty inputs and safe integers.
- This entry defaults to automatic margins. Supply `extensions` to choose your own
  presentation. Use `/spec` for existing connections or inline arrays without FDL.

## Connecting without the renderer

Use `@queria-io/viz/queria` for the same connection as the main entry without importing the
chart, map or React implementations. The two entries share the same DuckDB instances.

```ts
import { connect } from "@queria-io/viz/queria"

const connection = connect({ datasets: ["queria/e_stat"] })
const sources = await connection.sources()
```

Pass `{ connection }` to the viewer to draw a document using this connection. For other
data providers the viewer only needs an `arrow(sql, options)` method returning Arrow IPC
bytes (see `ArrowConnection` from `/viewer`). Respect the requested schema for temporary
tables. Without `sources()`, recordings carry no dataset versions and previously recorded
answers with nonempty versions cannot be validated and are skipped.

Neither `/viewer` nor `/runtime` imports the Queria client, FDL, or DuckDB. These subpaths
share an npm package, so installing it still installs its dependencies.

## Embedding a viewer

Import `@queria-io/viz/viewer` for charts, linked views, tables and KPIs. It accepts the same documents, connections, Mosaic connectors and recorded answers as the main renderer. It also draws inline rows without a connection.

```ts
import { renderSpec } from "@queria-io/viz/viewer"

const view = await renderSpec(element, {
  plot: [{ mark: "barY", data: [{ city: "A", n: 7 }, { city: "B", n: 4 }], x: "city", y: "n" }],
})
await view.settled()
// When removing the chart:
view.finalize()
```

The viewer has no built-in database or map renderer. To enable maps, supply a loader. It runs once per document containing a map, including maps in concatenated views or other tabs. If the loader throws or rejects, the viewer calls `onError` once and displays the error in each map while rendering the other views.

```ts
import { renderDoc } from "@queria-io/viz/viewer"

const view = await renderDoc(element, doc, {
  connection,
  loadMap: () => import("@queria-io/viz/mosaic-map"),
})
```

The main entry, React component and custom element provide the loader automatically. The viewer changes which modules a browser bundle needs. The npm package still installs the same dependencies.

For point selections, pass `selectionLabels` to `renderDoc` to name values on the clear buttons.
For example, `{ selectionLabels: { region: { code: { "01": "Hokkaido" } } } }` displays
Hokkaido for the `code` field of the `region` selection. The filter and snapshot keep
the original string `"01"`. Ranges and descriptions supplied by the selection source keep their own text.

### Bundling a fixed set of views

For a dedicated viewer, install esbuild as a development dependency. Have the browser entry import `renderDoc` or `renderSpec` from `@queria-io/viz/viewer`. At build time, supply the same document or Mosaic spec to the plugin.

```js
import { readFile } from "node:fs/promises"
import { build } from "esbuild"
import { featuresOf, specBundle } from "@queria-io/viz/esbuild"

const doc = JSON.parse(await readFile("dashboard.json", "utf8"))
console.log(featuresOf(doc))
await build({
  entryPoints: ["viewer.js"],
  outfile: "dist/viewer.js",
  bundle: true,
  format: "esm",
  minify: true,
  plugins: [specBundle(doc)],
})
```

Pass an array to `specBundle` to share a build across documents. The plugin keeps the Plot exports required by Mosaic and the selected marks, including theme grids and frames. It omits unused Queria controls. Map documents still require the viewer’s `loadMap` option.

If `featuresOf(doc).fallback` lists unsupported marks or dynamic views, the plugin keeps the general viewer for the whole build. A specialized viewer rejects a new document requiring missing features before replacing the current view. Rebuild when the set of views changes. Keep unrelated Mosaic views in a separate build, as they would use the same Plot exports.

## Rendering a native Mosaic spec

Use `@queria-io/viz/spec` for a trusted [Mosaic specification](https://idl.uw.edu/mosaic/).
It passes the spec directly to Mosaic, including plot defaults, layouts, inputs and
selection definitions. A chart with inline rows needs no database.

```ts
import { renderSpec, type Spec } from "@queria-io/viz/spec"

const spec: Spec = {
  plotDefaults: { width: 360 },
  plot: [{ mark: "barY", data: [{ city: "A", n: 7 }, { city: "B", n: 4 }], x: "city", y: "n" }],
}
const view = await renderSpec(element, spec)
await view.settled()
// Use view.params to access Mosaic params and selections.
// When removing the chart:
view.finalize()
```

Give `renderSpec` either a viz `connection` or a Mosaic `connector`. A connection
runs queries via `arrow` and loads named arrays via `loadTable`. The default
schema belongs to the view and is released on `view.finalize()` if the connection
supports it. Set `preagg: { schema: "q_spec" }` to manage your own schema instead.
A custom connector handles Mosaic data definitions itself. Each render uses a
separate Coordinator. Mosaic's `baseURL`, `preagg` and `consolidate` options are supported.
The runtime supports Mosaic's nested casts for numeric brush bins on one or
two axes. Bins group values at pixel resolution. If an endpoint must distinguish
two values within a pixel, disable pre-aggregation to filter on the data values.
Only render specs you trust, as data definitions may execute SQL.

Pick individual extensions for the same spec. With a tree-shaking bundler, unused
extensions can be omitted from the build.

```ts
import { autoMargins, numberFormats, labels, theme } from "@queria-io/viz/extensions"

const chart = await renderSpec(element, spec, {
  extensions: [autoMargins(), numberFormats("ja-JP"), labels(), theme("digital")],
})
await chart.settled()
// On unmount:
chart.finalize()
```

- `autoMargins()` measures tick labels on each draw and hides overlapping x and y ticks at any width. Thinning the ticks preserves the bars and selection targets. Use it with a theme when a larger font needs more space.
- `numberFormats(locale?)` shortens amounts and handles named formats such as `abs-compact`.
- `labels()` writes values on a single bar series or at line ends when there is room.
- `theme(setting?, { tone, font })` sets the palette, grid and typography.

Additional extensions can be selected individually from the same import.

- `fitWidth()` uses the container width at render time for a single plot without an explicit width.
- `axes(locale?)` reserves space for axis labels, hides redundant column names and localizes Japanese date ticks. With `axes()` the host language also supplies the fallback locale for `numberFormats()`.
- `legends()` adds color legends and fits them into free space when possible. Like the viewer this hides Plot warning badges. Inspect console warnings during development.
- `markOrder()` orders line points and stacked series unless the mark specifies an order.
- `tooltips()` provides formatted hover values. `highlightLabels()` adjusts text contrast on dimmed bars when a Mosaic highlight changes.
- `table()` formats Mosaic table cells using the host language.

Order is immaterial. The first instance of each extension wins. These options
only change the presentation. Use Mosaic's `filterBy` on matching fields.
Use `renderSpec` from `/viewer` or the main entry for the full document defaults,
recording and controls. Use `renderDoc` for document blocks, selection chips and tabs.

## Linking plots and saving state without a document

Use two named arrays with `viewerConnection()`. Click a bar to filter the population chart. The relation maps `population.pref` to `regions.code`. Values are illustrative.

```ts
import { renderSpec } from "@queria-io/viz/spec"
import { viewerConnection } from "@queria-io/viz/runtime"
import { relations, selections, state } from "@queria-io/viz/interactions"

const connection = viewerConnection()
const view = await renderSpec(el, {
  data: {
    regions: [{ code: "13", price: 80 }, { code: "27", price: 55 }],
    population: [
      { pref: "13", year: "2024", people: 140 }, { pref: "13", year: "2025", people: 142 },
      { pref: "27", year: "2024", people: 88 }, { pref: "27", year: "2025", people: 87 }
    ]
  },
  params: { region: { select: "single" } },
  vconcat: [
    { plot: [
      { mark: "barY", data: { from: "regions" }, x: "code", y: { avg: "price" } },
      { select: "toggleX", as: "$region" }
    ] },
    { plot: [
      { mark: "barY", data: { from: "population", filterBy: "$region" },
        x: "year", y: { sum: "people" } }
    ] }
  ]
}, {
  connection,
  extensions: [relations([
    { from: "population", to: "regions", on: { pref: "code" } }
  ])]
})
await view.settled()

const input = selections(view)
const session = state(view)
const unsubscribe = input.subscribe(name => console.log(name))
await input.select("region", { code: "13" })
const saved = JSON.stringify(session.snapshot())
await input.clear("region")
await session.restore(JSON.parse(saved))
```

Name each array with ASCII letters, digits or underscores. Supply at least one record. Keep each column to one type (strings, finite numbers within the safe integer range, booleans or valid `Date` objects). Missing values become null. Empty arrays and mixed types raise errors. Await `view.settled()` to catch unhandled mark query failures. Call `view.finalize()` when removing a chart, then `connection.dispose()` once no views use the connection.

Use native `filterBy` alone for matching fields. To link different keys, provide all relationships in one `relations` call. If no mark sets the selection, pass its origin as the second argument, for example `relations(links, { region: "regions" })`.

`selections(view)` also provides `setParam(name, value)` for scalar parameters and `clear()` for all selections. The snapshot stores declared parameters only. It supports JSON scalars, points (including composite keys), and one- or two-dimensional numeric or date ranges on named columns. A single selection can hold several conditions.

For example, declare `period: { select: "intersect" }` in `params` and add `{ select: "intervalX", as: "$period" }` to a plot with a continuous year axis. A second plot can use `filterBy: "$period"`. The snapshot saves data bounds, so a brush can move to its new pixel position after a resize. Keep the same plot and interactor order and mount all saved brushes before restoring. Polygon selections are unsupported.

To reopen, render the same spec and call `state(newView).restore(JSON.parse(saved))`. Call `unsubscribe()` to stop listening and `view.finalize()` when removing the view.

## Running viewer SQL locally

Use the optional `@queria-io/viz/runtime` entry to run SQL over inline values or Arrow IPC tables. It does not fetch datasets. The runtime runs a subset of SQL with Squirreling, including filters, grouped aggregates and joins. Check the queries you use before switching connections.

```ts
import { viewerConnection } from "@queria-io/viz/runtime"
import { renderDoc } from "@queria-io/viz/viewer"

const connection = viewerConnection()
const view = await renderDoc(element, doc, { connection })
await view.settled()
// When removing the document:
view.finalize()
connection.dispose()
```

Use one connection per embed. For direct queries, call `await connection.loadTable(name, ipc, { schema })` with Arrow IPC bytes or a standard Base64 string and then `await connection.arrow(sql, { schema })`. Each schema is private to the connection. Replacing a table invalidates derived tables in that schema. Pass an AbortSignal as `signal` to dispose on abort. The optional `sources` list supplies credits only.

Supported values include text, booleans, safe integers, floating-point values, day dates, timestamps and decimals with safe unscaled integers that round-trip through the SQL engine. Unsupported types and inexact values raise errors.

For a nonempty table of non-null Int32 and Float64 columns, the viewer keeps a private copy of the typed arrays. It can return plain projections, filter an integer column with an `IN` list, and count up to 4,096 distinct integer keys in ascending order without building row objects. This includes the selection flag added by a linked chart. Other queries can scan the same columns through Squirreling. Tables containing nulls or other types use the row decoder.

Both paths can reuse the most recent ordered counts on an integer key when a selection changes. Replacing a table invalidates its cached counts.

## Datasets

Declare every dataset the SQL reads by its fully qualified name (`handle/name`). In SQL, refer to it by the last part of the name, as in `e_stat.<schema>.<table>`. To read two datasets with the same name, give them aliases: `{ a: "alice/e_stat", b: "bob/e_stat" }`.

## Documents with linked views

`renderDoc` draws a document whose charts, maps, inputs and tables are [Mosaic](https://idl.uw.edu/mosaic/) specs. The document's `data` become tables in DuckDB once, and its `params` (Mosaic's Params and Selections) are shared by every block, so a selection in one block filters the others. The blocks are drawn one at a time, each once the data it reads are tables, so a block that reads small data shows before a block that reads large data; the blocks of a tab are drawn when the tab is first shown. A Selection can start with a value, so a highlight shows some rows before anything is clicked: `{"select": "single", "value": {"pref": ["東京都"]}}` (the values of each column, row by row).

```ts
import { connect, renderDoc } from "@queria-io/viz";

await renderDoc(el, {
  layout: "flow",
  data: { lp: { type: "table", query: "SELECT city_code, use_category, current_price FROM reinfolib.real_estate.land_prices WHERE year = 2026" } },
  params: { cat: { select: "intersect" }, filter: { select: "crossfilter", include: ["$cat"] } },
  blocks: [
    { id: "b1", type: "spec", spec: { plot: [
      { mark: "barX", data: { from: "lp", filterBy: "$filter" }, x: { count: null }, y: "use_category" },
      { select: "toggleY", as: "$cat" },
      { select: "highlight", by: "$cat" },
    ], xTickFormat: "ja-compact" } },
    { id: "b2", type: "spec", spec: { map: [
      { mark: "area", data: { from: "lp", filterBy: "$filter" }, area: "city", code: "city_code", fill: { median: "current_price" } },
      { select: "toggle", as: "$filter" },
    ] } },
    { id: "b3", type: "spec", spec: { input: "table", from: "lp", filterBy: "$filter" } },
  ],
}, { connection: connect({ datasets: ["queria/reinfolib"] }) });
```

- Plots are drawn in Queria's look: marks are blue unless the spec colors them (gray next to marks colored by a column), and a `highlight` grays what is not selected.
- A plot with one bar or line mark has its values written on it: at the end of each bar, inside each part of a stacked bar that has room, and at the last point of each line. A plot with a `text` mark, without the axis of its values, or with `"labels": false` on the mark has none. The margins widen for a `text` mark past the end of the scale and for names turned under the x axis.
- Amounts on an axis are written in short form for the page's language (1400万, 14M) unless the spec sets a tick format, and without a sign when two groups are drawn on either side of 0. An axis of names or time has no label that only repeats a column's name, such as `year`. Bars keep the order of the rows when the SQL of their data ends with `ORDER BY` and the mark has no `sort`.
- A mark's `fill` or `stroke` by numbers runs from light to dark blue (dark to bright on a dark page, so that more stands out), and with `"colorScale": "diverging"` (or `colorPivot`) from red below 0 through white at 0 to blue above, as on the map. Up to seven groups get colors of their own; groups whose names start with a number, such as age groups, run from light to dark blue. More keep Plot's colors, and `colorScheme`, `colorRange` or `colorInterpolate` set the colors instead.
- Colors named by role follow the page: `"fill": "var(--queria-main)"` is one blue on a light page and a brighter one on a dark page. The roles are `main` (what the chart is about), `soft` and `strong` (parts of the same thing), `accent` (what to look at next to it) and `quiet` (what it is compared with), each with `on-` for text drawn on it, such as `var(--queria-on-main)`, and `ink` and `card` are the text and the background of a card. A color written as `#3460fb` stays the same on both.
- `"theme"` in a document or a spec sets the colors of its charts and maps, on light and dark pages: `"digital"` (the blue of Japan's Digital Agency Design System), `"queria"` (purple), `"colorblind"` (Okabe and Ito's colors), `"seaborn"` (a panel with a white grid) or `"fivethirtyeight"` (thick lines on gray). `{ "color": "#0b6e4f" }` makes a theme from one color, and moves a color that is too pale or too dark for the page until marks stand out from it (3:1). `defaultTheme` of `renderDoc` is the theme of documents that name none. `THEME_NAMES` lists the names, `isTheme(value)` checks one, and `themeOf(theme, "light").roles` gives its colors, such as for the swatches of a menu. `@queria-io/viz/themes` holds these alone, for pages rendered on a server. Colors written in the spec stay as they are, so name them by role.
- A click on a bar fades the others, and a second click brings them back. The text of a plot is not selectable. With a finger, a drag over an `interval` interactor scrolls the page.
- Blocks that read the same `data` are connected: a click on a bar filters the others by the column of its axis, and a click on an `area` or on a labeled `geo` shape by its code or label. A plot or a map with an interactor of its own is left to the document, `"link": false` on a block keeps it out, and the numbers written in text and descriptions do not change. Blocks that read different `data` are connected by `relations`, or by a Selection in `params`.
- `relations` say which data the rows of a data belong to, once for the document, and connect the blocks that read them: `"relations": [{ "from": "prices", "to": "cities", "on": "city_code" }, { "from": "ages", "to": "cities", "on": { "area_code": "city_code" } }]`. `on` is the column both have, or the columns of `from` with theirs in `to` (more than one for a key of several columns). A selection made on `cities` filters `prices` and `ages`, also through relations in a row, by the rows of `cities` it leaves: a click on a bar of city sizes shows the land prices and the ages of those cities. It does not go the other way, so a click on a use of land in `prices` leaves `ages` as it is, except that a value of the key passes: a city clicked on a map of `prices` is a city for every data. A Selection in `params` passes too when everything that sets it reads one data, such as a `menu` with `"from": "cities"`: write `"filterBy": "$size"` on the views of `prices`. Rows whose key is not in `to` show until a selection made on `to` filters them out. Relations that go around in a loop, or from one data to another in two ways, are refused.
- What the clicks selected is named above the blocks, with a button that clears it, and stays on view while the page scrolls. A page with a fixed header sets its height as `--queria-sticky-top`.
- A `menu` shows what a click sets in its `single` Selection. `{"input": "range", "from": "pop", "column": "year", "as": "$span", "label": "Years"}` picks the first and the last value of a column, together with an `intervalX` on the same Selection.
- `"ja-compact"` in a tick format writes 1.3万 and 2.5億; `"compact"` and `"percent"` follow the page's language. With `abs-` in front (`"abs-compact"`), numbers are written without their sign, such as for a population pyramid with one side below 0.
- `map` lists layers and interactors as a plot does: `area` colors areas by code (`area` is `prefecture`, `city` or `small_area`), `dot` places points by `latitude` and `longitude`, and `geo` draws a column of GeoJSON text or objects. `fill` is a column or one aggregate such as `{"median": "price"}`. A value keeps its color while the rows are filtered. `colorDomain` and `colorRange` on a mark set its colors, as they do beside a `plot`: the categories and their colors, or the two ends of the numbers (or the low end, the middle and the high end) and the colors from few to many. With `"colorScale": "threshold"`, `colorDomain` is the cuts and `colorRange` has one more color than cuts. `colorUnknown` is the color of the rows without a value. The legend follows them. Colors are written as `#rrggbb` or by role, and a mark without `fill` takes the last color of its `colorRange`. `{"select": "toggle", "as": "$name"}` selects the area or point clicked; with `"columns": ["code"]`, it selects the clicked row's values of those columns, as a `geo` mark needs (an `area` mark always selects by its `code`); the Selection's `reset()` clears the click. The row clicked is outlined, and is let go when another selection filters it out. `dot` is drawn with deck.gl (install `@deck.gl/core`, `@deck.gl/layers` and `@deck.gl/mapbox`) from the result's columns, so hundreds of thousands of points redraw in a fraction of a second; `label` and `popup` show on hover. `grid` counts the points (`latitude`, `longitude`) in view in the squares of Japan's grid square codes, of the 1st, 2nd or 3rd level as the map zooms in. `"maxZoom"` on a `grid` and `"minZoom"` on a `dot` switch from one to the other: from `minZoom`, a `dot` queries only the points in view. `{"select": "extent", "as": "$name"}` selects the rows in view (`columns`, or the `latitude` and `longitude` of the first mark), such as to count them in a plot; the map's own marks are not filtered by it. `"basemap"` beside `"map"` is `"minimal"` (land, water, borders and place names, in gray), `"standard"` (a street map) or `"photo"` (aerial photos with place names); without it, a map that colors areas, squares or shapes is `minimal` and others are `standard`. `"layers"` puts layers of maps.queria.io under the marks, whatever the base map: tables of Queria by name, such as `["nlftp.hazard.flood_inundation_areas"]`, and parts of the base map that `minimal` leaves out (`road`, `railway`, `building`, `landmark`). https://maps.queria.io/v1/layers.json lists them. Their colors are explained in the legend.
- `{"select": "click", "latitude": "$latitude", "longitude": "$longitude"}` in a `map` puts the point clicked into the Params `latitude` and `longitude` and shows it as a marker that can be dragged; with `"radius"` (meters, or a Param), a circle around it. With `"as": "$near"` and `"columns": ["latitude", "longitude"]`, the rows inside the circle are selected (`columns` of `click` and `extent` are the latitude column, then the longitude column). With `"search": "places"`, a search box over the map calls `functions.places` with `{ q, latitude, longitude }` (the map's center) and moves the point to the row picked (`label`, `latitude`, `longitude`).
- `{"select": "draw", "as": "$region"}` in a `map` puts tools on it to trace a region or to draw a polygon corner by corner, with the mouse or a finger, and selects the rows inside: views with `"filterBy": "$region"` show them alone, and with `relations` so do the views of the data that belong to those rows, such as the ages of the people of the towns drawn around. The region can be moved, the corners of a polygon can be dragged, and drawing another replaces it. A row is inside when its point is (`columns`, or the `latitude` and `longitude` of the first mark), so an area on the border counts whole or not at all. `"tools": ["polygon"]` leaves one tool. [Terra Draw](https://github.com/JamesLMilner/terra-draw) does the drawing, and is loaded when a tool is first pressed.
- As in Plot's marks, `data` can be the rows themselves, `[{...}, ...]`, instead of `{"from": ...}`: they are drawn as they are, with no SQL, and a document whose marks all have their rows draws without a connection. `filterBy`, `filter` and aggregates such as `{"median": "price"}` read SQL, so they do not apply to rows: give the rows already filtered and aggregated. A `grid`, and `minZoom` or `maxZoom` on a mark, need a table. `await mapOf(el)` in `@queria-io/viz/mosaic-map` gives `{ map, entries, tone, locale }` of a map element (`.queria-map`) once its style has loaded, or null for another element: `map` is the MapLibre map, such as to add controls or fit it to other bounds.
- `{"mark": "arrow", "x1": ..., "y1": ..., "x2": ..., "y2": ...}` draws an arrow from one longitude and latitude to another, as Plot's `arrow` does; arrows both ways between two places bend apart.
- Data of type `compute` are made by a JavaScript function: `{"type": "compute", "fn": "isochrone", "args": {"latitude": "$latitude", "longitude": "$longitude", "minutes": 10}}` calls `functions.isochrone` of the options with the values of its args. Its rows become a table that specs and the SQL of other data read. When a Param in the args changes, the function runs again, the data whose SQL reads the table are made again, and every view queries again. A function is `{ columns: { name: "DOUBLE", ... }, run: async (args, { query }) => rows }`, and `query(sql)` runs SQL through the same connection.
- Mosaic's `table` input is drawn as Queria's table.
- `layout: "flow"` stacks the blocks; `layout: "grid"` places them on 12 columns by `place` (`x`, `y`, `w`, `h`, rows of 64px), or in one column, from the top row and left to right, when the element is narrower than 640px (`isNarrow(width)`), with figures and numbers on cards; `--queria-card`, `--queria-card-border` and `--queria-tab-accent` set the colors of the cards and tabs. A block's `description` is a line under its title that says what to read from it, and takes `:value[text]{...}` directives as text does. On a figure narrower than 480px, labels that would run into each other are left out, and long names on a y axis take two lines at any width. `reserve: (block) => px` leaves room under a block for a line the page adds. Text blocks show their Markdown as plain text unless `text` draws it.
- `renderSpec(el, spec, options)` draws one spec with its own `data` and `params`. In HTML, `<queria-doc datasets="..." src="doc.json">`; in React, `<Doc doc={doc} />`.

### Control a document from JavaScript

Declare the inputs you want to control in the document's `params`, such as
`{ region: { select: "single" }, year: 2020 }`. Use their names without the leading
`$`. A point selection names the columns on the originating view.

```ts
const view = await renderDoc(element, doc, { connection })
await view.settled()
const stop = view.subscribe(name => console.log(name, view.snapshot().params))
await view.select("region", { prefecture_code: "13" })
await view.setParam("year", 2025)
const saved = JSON.stringify(view.snapshot())
await view.clear("region")
await view.restore(JSON.parse(saved))
stop()
view.finalize()
```

For a new mount, pass the parsed snapshot to `renderDoc` with a connection. The
snapshot is a copy of the original document with current initial values. It can
contain SQL and inline data. Review it before sharing. Keep dataset versions,
credentials and any recorded Arrow data separate. To restore in place, use a
snapshot of the same document. Only its parameter values are applied.

- `select` replaces the named selection. For multiple points, supply equally long
  arrays, e.g. `{ code: ["01", "02"], year: [2020, 2025] }` selects two pairs.
  `clear()` clears all directly declared selections and keeps scalar parameters.
- Changes made in the charts and by the API notify subscribers at most once per
  name per frame. Each mutation waits for the view to settle. Call the returned
  function to unsubscribe. Finalizing the view stops notifications.
- Snapshots support JSON documents with scalar parameters, points and numeric or
  date ranges, including multiple clauses per named selection. Restore with
  the same mounted plots in the same order. Polygon brushes throw on snapshot. Derived selections using `include` are rebuilt. Generated
  links, active tabs and map cameras are outside this API. Declare an explicit
  selection for any click you want to save.

### Chart tooltips

Charts and maps show the same tooltip, and follow the same rules:

- Hovering shows values and changes nothing. The tooltip stays beside the pointer, on the side where it covers the least of the numbers and the legend. On lines and dots a ring marks the row it is about. The tooltip closes when the pointer leaves, or with Escape.
- A click selects: the bar stays and the others fade, or the area on the map is outlined, and the connected blocks show it. Bars and areas there keep the whole behind it, faint, without the click but with the other filters; lines, tables and numbers show the selection alone. A second click, one beside the marks, or the button above the blocks lets it go.
- A finger does not hover, so a tap does both.

A title with several lines makes the tooltip: the first line is the heading, and each `name: value` line is a row. A unit at the end of the name, as in `Population (people): 1,200`, goes after the value.

Use axis labels with units, for example `xLabel: "Households"` and `yLabel: "Population change (people)"`. The default tooltip keeps a mark's title column alongside its values. A bar chart with a hidden value axis can also use a block title such as `Population | people` or `人口 ｜ 推計・人`. Without a label or a unit-bearing title the chart falls back to the field name. Use `yTickFormat: "percent"` for fractions such as 0.125. A percent sign in the label alone leaves 12.5 as 12.5.

Set `tip: false` to turn hover off. For custom text, use a SQL title or set a title and an explicit tip object. Tooltips follow the document theme. On a dark page, dark hex text offset above or to the right of a matching bar uses the foreground color. Omit the text fill for labels that should always follow the theme.

### Recorded answers

With `record: true`, call `await view.recorded()` after drawing. The result contains `versions`, SQL `answers` and, when eligible, `tables` keyed by the names of the document's `type: "table"` data. Answers and tables are Base64 Arrow IPC streams. DuckDB now leaves DECIMAL columns in IPC at their original precision and scale. Row consumers may still convert values to JavaScript numbers.

Only share a record if recipients may read **all rows and columns**, including tables on hidden tabs. If any table exceeds 10,000 rows or depends on changing computed data, the whole record falls back to answers only. The row limit does not limit bytes. Save the record alongside the document and verify the document and dataset versions before passing a record with tables to the viewer.

```ts
import { renderDoc } from "@queria-io/viz/viewer";

const view = await renderDoc(element, doc, {
  recorded,
  tableConnection: async () => {
    const { connect } = await import("@queria-io/viz");
    return connect({ datasets: [] });
  },
});
await view.settled();
```

Recorded hits need no engine. The first missing query opens the supplied connection once, loads the saved tables in a private schema and runs the new query there. The original table queries are skipped. A connection with `arrow` and `loadTable` can also be supplied directly via `connection` if it provides `sources`. Without a table loader, a miss raises `NoAnswerError`. Call `view.finalize()` when the document is removed.

For older answers-only records, keep supplying the original `connection`. It checks versions and handles queries missing from the record as before.

`specSvg(spec, { recorded, sources })` draws a spec with a plot as an SVG image on a solid background, with the sources and the Queria logo under it; `specPng` makes it a PNG in browsers. A spec of a map is drawn as the map with its points, legend and attribution, in browsers only (`mapSvg` in `@queria-io/viz/mosaic-map` does this for a map on the page). Exports include all plot panels and their legends. Browsers preserve the displayed layout and wrapped legend labels. In Node, set up a DOM such as jsdom's first. Without layout measurements, panels follow the spec's rows and columns and legend entries stack vertically.

### Inspect plot labels

In a browser, inspect at each intended width. A spec with an explicit plot width keeps it, just as in `specSvg`.

```ts
import { inspectSpec } from "@queria-io/viz";

const report = await inspectSpec(spec, { connection: q, width: 354 });
for (const issue of report.issues) {
  if (issue.kind === "overlap") console.log(issue.a.text, issue.b.text, issue.width, issue.height);
  else console.log(issue.label.text, issue.left, issue.right, issue.top, issue.bottom);
}
```

Adjust the spec and run the check again. To check an existing HTML container or mounted SVG without rerunning queries, call `inspectLabels(root)` after `await doc.settled()` and `await document.fonts.ready`. The report is JSON-serializable. Label positions are in CSS pixels relative to the root. The index is in SVG text order, including skipped nodes. The report stops at 100 warnings and sets `truncated` if more are found. Check `checked` before interpreting an empty list. A hidden or unmeasurable root throws.

These checks use axis-aligned bounding boxes of SVG text, with a tolerance of one CSS pixel. They can flag rotated text whose glyphs do not touch. They check the frame and nested SVG viewports, not arbitrary clip paths, HTML labels, maps or collisions with marks. They never edit the spec.


## HTML without a build step

Load the elements from jsDelivr. MapLibre and DuckDB WASM are loaded from the same CDN when a map or a query first needs them, so a single HTML file is enough.

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/@queria-io/viz@0.32/elements/define/+esm"></script>

<queria-doc datasets="queria/e_stat" src="doc.json"></queria-doc>
```

Set `preferLiteBasemap: true` in the options of `renderDoc` or `renderSpec`, on the React `Doc` component, or use the `prefer-lite-basemap` HTML attribute. Maps with only visible dot marks use a background of water, borders and place names. An explicit `basemap`, additional map layers or any other visible mark keeps the usual style. If the compact style cannot be fetched, the viewer retries with the standard style. The default is unchanged.

`src` loads the document from a URL; `doc` takes it as JSON instead. `cooperative-gestures` keeps the wheel and one finger for scrolling the page over its maps, for maps inside a feed or a chat. Maps load their style from [maps.queria.io](https://maps.queria.io/v1/styles/light.json): `map-key` (`mapKey` in `renderDoc`) is the API key it counts the loads against; without one, only the base maps load, and `layers` are left out. In a module script, import the functions from `https://cdn.jsdelivr.net/npm/@queria-io/viz@0.32/+esm`.

## HTML with a bundler

```html
<script type="module">import "@queria-io/viz/elements/define";</script>

<queria-doc datasets="queria/e_stat" src="doc.json"></queria-doc>
```

## React

```tsx
import { Doc, QueriaProvider } from "@queria-io/viz/react";

<QueriaProvider datasets={["queria/e_stat"]}>
  <Doc doc={doc} />
</QueriaProvider>;
```

## JavaScript

```ts
import { connect, renderDoc } from "@queria-io/viz";

const q = connect({ datasets: ["queria/e_stat"] });
await renderDoc(el, doc, { connection: q });
const rows = await q.sql(sql);
```

SQL that calls `ST_*` functions loads the DuckDB spatial extension on first use. `ST_Distance_Sphere`, the `ST_*_Spheroid` functions and `ST_Transform` on EPSG:4326 read points as (latitude, longitude); wrap a (longitude, latitude) geometry in `ST_FlipCoordinates`.

To read datasets that are not public, pass a data token (`qd_...`) or a function that returns one: `connect({ datasets, token })`. The token is sent to the Queria API and to the hosts of the declared datasets. DuckDB is shared by the page, so use one token per page.

Under each table and number that ran SQL, a folded "SQL" section shows the query and links to queria.io, where readers can rerun and change it without signing in, and save it as a report. In JavaScript, `await q.shareUrl(sql)` returns the link. Without a connection, `shareLink(sharePayload(sql, [{ alias: "e_gov", qualifiedName: "queria/e_gov" }]))` makes the same URL. Write each table as one SQL statement, with its steps as `WITH` clauses, so the link carries everything needed to reproduce it.

## Tables

A table is Mosaic's table input in a document: `{"input": "table", "from": "lp"}`, with Mosaic's options (`columns`, `filterBy`, `height`, `width`, `align`, `as`, and in JavaScript `format`, whose functions replace Queria's text for their columns). Rows are fetched as they scroll into view, and a click on a column header sorts by that column (again for descending). There is no `limit`: to show only the first rows, write `LIMIT` in the query of the data the table reads.

When a table is about to open, call `preloadTable()` from `@queria-io/viz` alongside the request for the first rows. It loads the Arrow encoder and the document renderer in parallel. It does not read data or load the Plot compiler. This step is optional.

Use `await tablePage(columns, rows)` for later batches with the same column definitions as `tableAnswers`. It returns Arrow IPC bytes without encoding column descriptions or wrapping the data in base64.

For a scrollable table with single-line rows, set `"virtualRows": true` on the table input. This keeps the visible rows and a small margin in the DOM. Loaded batches stay available for scrolling back and selection. The header sorts the whole result as usual. Only mounted rows are available to browser find and copy. Leave the option off for printing or variable-height content. Tables with custom format functions always render all loaded rows.

With dynamic imports preserved, a flow document containing a single virtual table over one SQL view can skip loading Plot and the Mosaic spec compiler. Set an explicit height and a list of column names. Parameters, links between views and custom table options use the full renderer.

Numbers are shown with every decimal digit, and very small or large ones keep their exponent (`1e-7`). Integers are grouped from 10,000, except in columns named as codes, IDs or dates (`lg_code`, `year`, `yyyymm`, `市区町村コード`). Dates are written in ISO 8601, and http and https addresses are links that open in a new tab. Every value stays on one line; text longer than `--queria-table-cell-width` (24em by default) ends with an ellipsis and shows in full on hover. Every other row is shaded. The colors follow the page's text color; `--queria-table-border`, `--queria-table-muted`, `--queria-table-header-background`, `--queria-table-stripe` and `--queria-table-link` change them, `--queria-table-font` changes the font, and `--queria-table-null` (a CSS string such as `"NULL"`, empty by default) is the text shown for NULL.

## Numbers

A `kpi` input in a document shows one number large, with its change from another number under it:

```json
{ "input": "kpi", "from": "pop", "filterBy": "$filter", "value": { "sum": "population" }, "compare": { "sum": "population_prev" }, "label": "人口", "unit": "人" }
```

`value` and `compare` are aggregates over the rows the selection lets through, as `fill` on a map (`{"sum": "col"}`, `{"count": null}`, `{"sql": "sum(a) / sum(b)"}`), or a column of data with one row. The change is written as "前年比 +0.9% (+1.3万人)". Numbers from 10,000 are written with 万 and 億 on Japanese pages and K, M, B elsewhere; `"compact": false` writes them in full. With `"unit": "%"`, the change is in points. `compareLabel` replaces "前年比".

A `value` input shows a number or text in a sentence, with the same `from`, `filterBy`, `value`, `unit` and `compact`. In a text block, write it as a directive, and it changes with the views as the plots do:

```md
:value{from=area value=name}の人口は :value[約140万]{from=pop sql="sum(population)" unit=人 filterBy=$filter} です。
```

`value=col` reads a column and `sql="..."` an aggregate (`$name` is a Param). The text in brackets is shown until the result arrives. Strings keep their spelling and leading zeros. Cast a year to VARCHAR to display 2045 without a thousands separator. A missing value displays as –. A directive in code is text. `textValues(markdown)` (also in `@queria-io/viz/value`, which needs no DOM) reads the directives of a text block, or says why one cannot be read; a `text` function of your own gets their elements, in the order `splitTextValues` finds them, to put in the text it draws.

`formatValue(value, options, locale)` from `@queria-io/viz/value` formats a result with the same `unit` and `compact` options. It returns plain text. Use `textContent` to display it.

Pass `onMetadata: ({ title, description }) => { ... }` to `renderDoc` to resolve `:value` directives in the document's `title` and `description`. The callback receives plain text by the time `settled()` resolves and again when the values change. Missing results use the bracketed placeholder or “–”. Without the callback, those fields do not run any queries.

## Maps of your own

To draw rows on a MapLibre map of your own, call `addMapLayers(map, [{ layer, rows }, ...], { below })` once its style has loaded. A `layer` puts rows on the map by area code (`area` is `prefecture`, `city` or `small_area`, `code` is the column), by position (`latitude` and `longitude` columns) or by GeoJSON geometries (`geometry` is a column of GeoJSON text or objects, such as `ST_AsGeoJSON(geom)`). Geometries with lines are drawn as lines with a white casing; a polygon collected with a line in a `GeometryCollection` is drawn as its arrowhead. `color` colors by a column: numbers with a sign (some below zero, some above), unless a `palette` is set, from red through white at zero to blue, both sides to the same bound with the outer 2% taking the end colors; other numbers (also numbers written as text) from light to dark blue, on a log scale with the middle value in the legend when a few values are far larger than the rest, and lines from thin to thick; other values one color each in the order they first appear, with the values after the seventh gathered in gray as "Other". `scale` (`category`, `linear`, `log` or `diverging`) sets the coloring instead, `ends` puts words for the two ends under the legend (such as `["減少", "増加"]`), and `palette` (`blues`, `reds`, `greens`, `oranges`, `purples` or `grays`) the ramp. The legend (`"legend": false` hides it) is titled by `name` or else the column. `label` names a row on hover or tap, under `name`, and `popup` lists more columns to show there. Numbers on the legend and on hover follow `locale`, by default the page's `lang`. A layer added with the id `ROWS_LAYER` can be listened to for clicks on the rows (a feature has the area `code`, or the `row` index for points and geometries).

Areas go under lines and lines under points; a layer without `color` takes its own color. `below: { fill, point }` names your layers to put areas, and lines and points, under. Areas need the boundary sources of Queria's style (`MAP_STYLES`, `mapStyleUrl(tone, key)`, `boundarySource(area)`). It returns each layer's legend entry and `error` (why no row could be placed), the bounds of all the rows, `remove()`, and `textAt(point)`, the hover text of the rows under a point. `popups: false` shows no popup on hover or tap, for a map that opens popups of its own with that text. `index` keeps a layer's own color when others are hidden. `legendElement(layers, theme, { locale, corner })` draws their legend in the top left (or `bottom-left`) corner.

With a bundler, maps need `maplibre-gl`; install it only when you use maps. The map height of a document is the CSS variable `--queria-map-height` (400px by default).

## Content Security Policy

Pages with a Content Security Policy, such as apps inside AI chats, must allow these sources. When one is missing, the error names it.

- `script-src`: `https://cdn.jsdelivr.net` (when loaded from jsDelivr) and `'wasm-unsafe-eval'`
- `worker-src`: `blob:`
- `connect-src`: `https://api.queria.io`, `https://data.queria.io` (the declared datasets), `https://maps.queria.io` (maps), `https://cyberjapandata.gsi.go.jp` (maps with `"basemap": "photo"`), `https://extensions.duckdb.org`, `https://cdn.jsdelivr.net` (DuckDB WASM)
- `style-src`: `https://cdn.jsdelivr.net` (maplibre-gl's CSS, for maps)
- `img-src`: `data:` and `blob:` (for maps)

Where the page cannot run SQL, or cannot reach any of these hosts, `renderDoc(el, doc, { recorded })` without a connection draws a document, its tables included, from its recorded answers; show the sources and licenses of the datasets yourself.

## License

MIT

## Copy a dashboard or host it in an iframe

Use `@queria-io/viz/embed` for a trusted, public dashboard with inline rows or recorded tables.
The output contains the document (including SQL) and **all rows in its tables**, even those hidden by a filter.
Review the data, credits, redistribution rights and document content before sharing. Never include secrets.
Only use recordings of the same document and dataset versions. The caller checks versions.

Bundle the embed entry as browser ESM once, for example from this repository after `pnpm build`:

```sh
pnpm exec esbuild dist/embed.js --bundle --platform=browser --format=esm --minify --outfile=embed.js
```

Host that file at the module URL below. Allow cross-origin module requests from sites using the JavaScript.
For a live connection, render with `record: true` and get the tables with `await view.recorded()`.
When replaying a record, pass that original record. Omit it for inline rows.

```js
import { exportDashboard } from "@queria-io/viz/embed"

const options = {
  recorded,
  moduleUrl: "https://charts.example/embed.js",
  frameUrl: "https://charts.example/chart.html",
  parentOrigin: "https://app.example",
}
copyButton.onclick = () => navigator.clipboard.writeText(exportDashboard(view, options).javascript)
```

The [button example](example/export.ts) also downloads HTML and copies the iframe tag.
Clipboard access requires a secure context and user interaction. Each export calls `view.snapshot()`.
Wait for the view to settle before enabling export.

- Use the JavaScript as a module on a page with `<main id="dashboard"></main>`. It exports `view`. Call `view.finalize()` when removing it.
- Serve the returned `html` at `frameUrl` and paste the returned `iframe` in the other site. The tag references that file. To change the initial state, replace the hosted HTML or use a new URL. Export never uploads anything.
- The HTML runs an inline module. Configure the hosting site's script policy accordingly and allow framing by the parent site.
- The optional exact `parentOrigin` enables control by the direct parent only. It does not restrict reading the hosted HTML. Use a trusted, dedicated origin for each site.

### Control the embedded view

```js
import { connectDashboard } from "@queria-io/viz/embed"

const client = await connectDashboard(document.querySelector("iframe"))
const stop = client.subscribe(name => console.log(name))
await client.select("region", { code: "27" })
const saved = JSON.stringify(await client.snapshot())
await client.clear()
await client.restore(JSON.parse(saved))
stop()
client.close()
```

Connect one client per frame, reconnect after navigation and close it when done. The default timeout is 10 seconds per connection or request. Pass `{ timeout: 5000 }` for five seconds.
The client also exposes `setParam` for scalar values. Restore applies the named parameters of the same document.
The viewer recomputes selections with the local runtime. Its SQL limits and the snapshot limits apply.
Maps, custom compute functions and incomplete table recordings cannot be exported.

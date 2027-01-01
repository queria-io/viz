import { clauseInterval, clauseIntervals, clausePoints, type Selection, type SelectionClause } from "@uwdata/mosaic-core";

// Keep the Mosaic plot adapter here. Scope ordinals to interactors writing this
// selection, in plot order, so two brushes on the same column stay independent.
type Scale = { apply(value: number | Date): number };
type Writer = {
  selection: Selection;
  clause(value: unknown): SelectionClause;
  value: unknown;
  scale?: Scale;
  xscale?: Scale;
  yscale?: Scale;
  brush?: { moveSilent(group: unknown, extent: number[] | number[][]): void };
  g?: unknown;
};
function writers(root: Element, selection: Selection) {
  const plots = root.matches("div.plot") ? [root] : [...root.querySelectorAll("div.plot")];
  return plots.flatMap(node => {
    const plot = (node as Element & { value?: { interactors?: Writer[] } }).value;
    return plot?.interactors?.filter(i => i.selection === selection && typeof i.clause === "function") ?? [];
  });
}

// Toggle keeps its own points for the next click but has no reset hook.
export function resetSelection(root: Element, selection: Selection) {
  if (!selection.clauses.length) return;
  const sources = writers(root, selection);
  for (const c of selection.clauses) {
    const writer = sources.find(w => w === c.source);
    if (writer && c.meta?.type === "point") writer.value = null;
  }
  selection.reset();
}

type Bound = number | Date;
type Range = [number, number] | [Date, Date];
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const number = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const scalar = (v: unknown) => v === null || number(v) || typeof v === "string" || typeof v === "boolean";
function bound(v: unknown): Bound {
  if (number(v) || (v instanceof Date && number(+v))) return v;
  if (record(v) && typeof v.date === "string") {
    const date = new Date(v.date);
    if (Number.isFinite(+date) && date.toISOString() === v.date) return date;
  }
  throw Error("Expected a finite number or ISO date for a brush bound");
}
function range(v: unknown): Range {
  if (!Array.isArray(v) || v.length !== 2) throw Error("Expected two brush bounds");
  const lo = bound(v[0]);
  const hi = bound(v[1]);
  if (typeof lo !== typeof hi || +lo > +hi) throw Error("Invalid brush bounds");
  return [lo, hi] as Range;
}

function columns(c: SelectionClause): string[] {
  return c.fields.map(f => {
    const name = (f as { column?: string }).column;
    if (!name || f.type !== "COLUMN_REF") throw Error("Expected a named selection column");
    return name;
  });
}

function rows(value: unknown, width: number) {
  const points = Array.isArray(value) ? value : [[value]];
  if (!points.length || !points.every(r => Array.isArray(r) && r.length === width && r.every(scalar)))
    throw Error("Expected rows of point values");
  return points as unknown[][];
}

export function saveClauses(root: Element, selection: Selection, clauses: SelectionClause[]) {
  const sources = writers(root, selection);
  return clauses.map(c => {
    const type = c.meta?.type;
    const fields = columns(c);
    const index = sources.indexOf(c.source as Writer);
    const source = index < 0 ? {} : { source: index };
    if (type === "point") return { type, fields, value: rows(c.value, fields.length), ...source };
    if (type !== "interval" || !fields.length || fields.length > 2) throw Error("Expected a point or interval clause");
    const encode = (v: unknown) => range(v).map(x => x instanceof Date ? { date: x.toISOString() } : x);
    if (!Array.isArray(c.value) || c.value.length !== 2) throw Error("Invalid brush extent");
    const value = fields.length === 1 ? encode(c.value) : c.value.map(encode);
    return { type, fields, value, ...source };
  });
}

// The data domain survives a change in container size. Move the existing brush
// silently so a pixel round trip does not shift the restored predicate.
function extent(writer: Writer, ranges: Range[]) {
  const scales = ranges.length === 1 ? [writer.scale] : [writer.xscale, writer.yscale];
  const pixels = ranges.map((r, i) => {
    const scale = scales[i];
    if (!scale) throw Error("Brush scale is unavailable");
    const pair = r.map(v => {
      const pixel = scale.apply(v);
      // Invert then apply may return 319.99999999999 for the original 320.
      return Math.abs(pixel - Math.round(pixel)) < 1e-8 ? Math.round(pixel) : pixel;
    }).sort((a, b) => a - b);
    if (!pair.every(number)) throw Error("Invalid brush position");
    return pair;
  });
  const [x, y] = pixels;
  return y ? [[x[0], y[0]], [x[1], y[1]]] : x;
}

/** Validate every clause before resetting any live selection. Never execute a saved predicate. */
export function prepareClauses(root: Element, selection: Selection, saved: unknown) {
  if (!Array.isArray(saved) || !saved.length || (selection.single && saved.length > 1)) throw Error("Invalid selection clauses");
  const sources = writers(root, selection);
  const seen = new Set<Writer>();
  const changes = saved.map(item => {
    if (!record(item) || !Array.isArray(item.fields) || !item.fields.length ||
        !item.fields.every(f => typeof f === "string" && f.length)) throw Error("Invalid selection columns");
    const fields: string[] = item.fields;
    let writer: Writer | undefined;
    if ("source" in item) {
      if (!number(item.source) || !Number.isInteger(item.source)) throw Error("Invalid selection source");
      writer = sources[item.source];
      if (!writer || seen.has(writer)) throw Error("Missing or duplicate selection source");
      seen.add(writer);
    }
    const options = { source: {} };
    let value: unknown;
    let clause: SelectionClause;
    let pixels: ReturnType<typeof extent> | undefined;
    if (item.type === "point") {
      if (writer?.brush) throw Error("Expected a point source");
      const points = structuredClone(rows(item.value, fields.length));
      value = points;
      clause = writer ? writer.clause(points) : clausePoints(fields, points, options);
    } else if (item.type === "interval" && fields.length <= 2) {
      if (!Array.isArray(item.value) || item.value.length !== 2) throw Error("Invalid brush extent");
      const ranges = fields.length === 1 ? [range(item.value)] : [range(item.value[0]), range(item.value[1])];
      value = ranges.length === 1 ? ranges[0] : ranges;
      if (writer) {
        if (typeof writer.brush?.moveSilent !== "function" || !writer.g) throw Error("Brush is unavailable");
        pixels = extent(writer, ranges);
        clause = writer.clause(value);
      } else {
        clause = ranges.length === 1 ? clauseInterval(fields[0], ranges[0], options) : clauseIntervals(fields, ranges, options);
      }
    } else throw Error("Unsupported selection clause");
    const actual = columns(clause);
    if (clause.meta?.type !== item.type || actual.length !== fields.length || actual.some((f, i) => f !== fields[i]))
      throw Error("Incompatible selection source");
    return () => {
      if (writer) {
        writer.value = value;
        if (pixels) writer.brush!.moveSilent(writer.g, pixels);
      }
      selection.update(clause);
    };
  });
  return () => {
    resetSelection(root, selection);
    changes.forEach(apply => apply());
  };
}

// The input of a range: a first and a last value to pick from those of a column, such as the years of a table. It says
// what an "intervalX" on a plot selects too, when both set the same Selection, and works with a finger or a keyboard.
import { clauseInterval, isSelection, MosaicClient, type Param, type Selection } from "@uwdata/mosaic-core";
import { column, Query } from "@uwdata/mosaic-sql";

export type RangeOptions = { from: string; column: string; as?: Param<unknown> | Selection; label?: string };

type Bound = number | string;

/** The first and last of the values inside the interval, or the ends when it is empty */
export const endsIn = (values: readonly Bound[], interval: unknown): readonly [number, number] => {
  const all = [0, values.length - 1] as const;
  if (!Array.isArray(interval) || interval.length !== 2) return all;
  const [lo, hi] = interval;
  const first = values.findIndex((v) => v >= lo);
  const last = values.findLastIndex((v) => v <= hi);
  return first < 0 || last < 0 || first > last ? all : [first, last];
};

class RangeInput extends MosaicClient {
  readonly element = Object.assign(document.createElement("div"), { className: "input" });
  readonly #options: RangeOptions;
  readonly #ends: readonly [HTMLSelectElement, HTMLSelectElement];
  #values: Bound[] = [];

  constructor(options: RangeOptions) {
    super(undefined);
    this.#options = options;
    const { as, column: name, label = name } = options;
    const pick = (end: string): HTMLSelectElement => {
      const select = document.createElement("select");
      select.setAttribute("aria-label", `${label} ${end}`);
      select.addEventListener("change", () => this.#publish(select));
      return select;
    };
    this.#ends = [pick("≥"), pick("≤")];
    const title = Object.assign(document.createElement("label"), { textContent: label });
    const dash = Object.assign(document.createElement("span"), { textContent: "–" });
    dash.style.margin = "0 8px";
    this.element.append(title, this.#ends[0], dash, this.#ends[1]);
    if (isSelection(as)) as.addEventListener("value", () => this.#follow());
  }

  query(): Query {
    const { from, column: name } = this.#options;
    return Query.from(from).select({ v: column(name) }).distinct().orderby(column(name));
  }

  queryResult(data: unknown): this {
    const rows = (data as { toArray(): { v: unknown }[] }).toArray();
    this.#values = rows.flatMap(({ v }) => (typeof v === "bigint" ? [Number(v)] : typeof v === "number" || typeof v === "string" ? [v] : []));
    this.#ends.forEach((s) => s.replaceChildren(...this.#values.map((v, i) => new Option(String(v), String(i)))));
    this.#follow();
    return this;
  }

  #follow(): void {
    const { as, column: name } = this.#options;
    const clause = isSelection(as) ? as.clauses.find((c) => c.source === this || String(c.fields?.[0] ?? "").replaceAll('"', "") === name) : undefined;
    endsIn(this.#values, clause?.value).forEach((at, i) => (this.#ends[i].selectedIndex = at));
  }

  #publish(changed: HTMLSelectElement): void {
    const { as, column: name } = this.#options;
    const [first, last] = this.#ends;
    // An end moved past the other takes it along.
    if (first.selectedIndex > last.selectedIndex) (changed === first ? last : first).selectedIndex = changed.selectedIndex;
    if (!isSelection(as)) return;
    const whole = first.selectedIndex === 0 && last.selectedIndex === this.#values.length - 1;
    const value: [Bound, Bound] | null = whole ? null : [this.#values[first.selectedIndex], this.#values[last.selectedIndex]];
    as.update(clauseInterval(name, value as never, { source: this }));
  }
}

export const queriaRange = (coordinator: { connect(c: MosaicClient): unknown }, options: RangeOptions): HTMLElement => {
  const client = new RangeInput(options);
  coordinator.connect(client);
  return client.element;
};

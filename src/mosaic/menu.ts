// Mosaic's menu, showing what its Selection holds when another view sets it: after a click on a bar or an area, the menu
// names what the page is filtered by, and its first option clears it. Mosaic 0.35.1 only follows a Param. The first
// option of a menu that reads a column is in the page's language, where Mosaic writes "All".
import { isSelection, type MosaicClient, type Selection } from "@uwdata/mosaic-core";
import { Menu } from "@uwdata/mosaic-inputs";

type MenuOptions = NonNullable<ConstructorParameters<typeof Menu>[0]>;

/** The values of the clauses: one for each row selected, or none when they select by other columns than the menu's */
const valuesOf = (selection: Selection, field: string): unknown[] =>
  selection.clauses.flatMap(({ fields, value }) =>
    fields?.length !== 1 || String(fields[0]) !== `"${field}"` || value === undefined || value === null ? [] : Array.isArray(value) ? value.flat() : [value],
  );

class FollowingMenu extends Menu {
  readonly #all: string;

  constructor(options: MenuOptions, all: string) {
    super(options);
    this.#all = all;
    // The other kinds of Selection keep the menu's own choice next to what the other views select.
    if (isSelection(this.selection) && this.selection.single) this.selection.addEventListener("value", () => this.follow());
  }

  follow(): void {
    // The options may still be on their way from the table.
    if (!this.data) return;
    const values = valuesOf(this.selection as Selection, this.field);
    // Several rows selected are no one option: the menu shows none.
    if (values.length > 1) this.select.selectedIndex = -1;
    else this.selectedValue(values[0] ?? "");
  }

  queryResult(data: unknown): this {
    super.queryResult(data);
    this.data = this.data.map((option: { value: unknown }, i: number) => (i === 0 ? { ...option, label: this.#all } : option));
    return this;
  }

  update(): this {
    super.update();
    if (isSelection(this.selection) && this.selection.single) this.follow();
    return this;
  }
}

export const followingMenu = (coordinator: { connect(c: MosaicClient): unknown }, options: MenuOptions, locale?: string): HTMLElement => {
  const client = new FollowingMenu(options, locale?.startsWith("ja") ? "すべて" : "All");
  coordinator.connect(client);
  return client.element;
};

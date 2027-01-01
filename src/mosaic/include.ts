// A single Selection keeps one clause, but Mosaic 0.35.1 does not tell the Selections that include it which clause was
// replaced. When a menu and a click on a bar set the same Selection, the ones that include it kept both and matched no
// rows. Remove this file once Mosaic relays the clause a single Selection drops.
import { isSelection, type Param, type Selection, type SelectionClause } from "@uwdata/mosaic-core";

/** The names a declared Selection includes: {"select": "intersect", "include": ["$area"]} is ["area"] */
export const includedBy = (p: unknown): string[] =>
  typeof p === "object" && p !== null && "include" in p ? [p.include].flat().filter((n) => typeof n === "string").map((n) => n.replace(/^\$/, "")) : [];

/** Take out of each Selection the clauses that the single Selections it includes no longer hold. */
export const dropReplaced = (active: ReadonlyMap<string, Param<unknown> | Selection>, declared: Readonly<Record<string, unknown>>, signal?: AbortSignal): void => {
  Object.entries(declared).forEach(([name, p]) => {
    const outer = active.get(name);
    if (!outer || !isSelection(outer)) return;
    includedBy(p).forEach((n) => {
      const inner = active.get(n);
      if (!inner || !isSelection(inner) || !inner.single) return;
      let held: readonly SelectionClause[] = [...inner.clauses];
      const follow = () => {
        const replaced = held.filter((c) => !inner.clauses.some((now) => now.source === c.source));
        held = [...inner.clauses];
        replaced.forEach((c) => outer.update({ ...c, value: null, predicate: null }));
      };
      inner.addEventListener("value", follow);
      signal?.addEventListener("abort", () => inner.removeEventListener("value", follow), { once: true });
    });
  });
};

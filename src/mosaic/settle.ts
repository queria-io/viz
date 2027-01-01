import type { Coordinator } from "@uwdata/mosaic-core";

const frame = (): Promise<void> =>
  new Promise((done) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => done()) : setTimeout(done, 16)));

// A query result can trigger another query (for example, after reading a domain).
export async function settle(coordinator: Coordinator, work?: Set<Promise<unknown>>, running?: () => Promise<void>) {
  for (let round = 0; round < 10; round++) {
    const pending = [...coordinator.clients].map((client) => client.pending);
    await Promise.all([...pending, ...(work ?? []), running?.()]);
    await frame();
    await frame();
    if ([...coordinator.clients].every((client, i) => client.pending === pending[i]) && !work?.size) return;
  }
}

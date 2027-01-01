import { type Coordinator, MosaicClient } from "@uwdata/mosaic-core";

const frame = (): Promise<void> =>
  new Promise((done) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => done()) : setTimeout(done, 16)));

// A query result can trigger another query (for example, after reading a domain).
export async function settle(coordinator: Coordinator, work?: Set<Promise<unknown>>, running?: () => Promise<void>) {
  const maxRounds = 10;
  for (let round = 0; round < maxRounds; round++) {
    const clients = [...coordinator.clients];
    const pending = clients.map((client) => client.pending);
    const results = await Promise.all([...pending, ...(work ?? []), running?.()]);
    // Mosaic resolves failed client requests with a QueryError.
    // Clients with an explicit error handler (e.g. metadata fallback) own their errors.
    const failure = results.find((result, i) =>
      result instanceof Error && clients[i]?.pending === pending[i] &&
      clients[i]?.queryError === MosaicClient.prototype.queryError);
    if (failure) throw failure;
    // A changed request already requires another round. Keep the two paint
    // frames for a stable result and for the final bounded attempt.
    if (round + 1 < maxRounds && clients.some((client, i) => client.pending !== pending[i])) continue;
    await frame();
    await frame();
    if ([...coordinator.clients].every((client, i) => client.pending === pending[i]) && !work?.size) return;
  }
}

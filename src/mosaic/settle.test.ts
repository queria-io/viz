import { MosaicClient, type Coordinator } from "@uwdata/mosaic-core";
import { afterEach, expect, it, vi } from "vitest";
import { settle } from "./settle.js";

afterEach(() => { vi.unstubAllGlobals(); });

function setup() {
  const client = { pending: Promise.resolve<unknown>(null), queryError: MosaicClient.prototype.queryError };
  const coordinator = { clients: new Set([client]) } as unknown as Coordinator;
  const frame = vi.fn((done: () => void) => done());
  vi.stubGlobal("requestAnimationFrame", frame);
  return { client, coordinator, frame };
}

it("only waits for paint once if the metadata query has already triggered the data query", async () => {
  const { client, coordinator, frame } = setup();
  client.pending = Promise.resolve().then(() => { client.pending = Promise.resolve(42); });
  await settle(coordinator);
  expect(frame).toHaveBeenCalledTimes(2);
});

it("checks for changes during paint", async () => {
  const { client, coordinator, frame } = setup();
  frame.mockImplementationOnce(done => { client.pending = Promise.resolve(42); done(); });
  await settle(coordinator);
  expect(frame).toHaveBeenCalledTimes(4);
});

it("reports a failure in the follow-up query", async () => {
  const { client, coordinator } = setup();
  client.pending = Promise.resolve().then(() => { client.pending = Promise.resolve(new Error("data")); });
  await expect(settle(coordinator)).rejects.toThrow("data");
});

it("still yields to paint on the final attempt when every query starts another", async () => {
  const { client, coordinator, frame } = setup();
  let rounds = 0;
  await settle(coordinator, undefined, async () => {
    rounds++;
    client.pending = Promise.resolve(rounds);
  });
  expect(rounds).toBe(10);
  expect(frame).toHaveBeenCalledTimes(2);
});

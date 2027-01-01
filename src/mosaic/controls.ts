import type { Param, Selection } from "@uwdata/mosaic-core";
import type { Doc } from "./doc.js";
import { bindParams, selectionControls, stateControls, type SelectionControls } from "./parameters.js";

export type { PointValues } from "./parameters.js";

export type DocControls = SelectionControls & {
  /** A new document with the current declared values as its initial values. */
  snapshot(): Doc;
  /** Apply only the parameters of a snapshot of the same document. */
  restore(saved: Pick<Doc, "params">): Promise<void>;
};

export function controls(root: Element, doc: Doc, active: ReadonlyMap<string, Param<unknown> | Selection>, ready: () => Promise<void>, settled: () => Promise<void>) {
  const controller = new AbortController();
  const binding = bindParams(doc.params ?? {}, active, ready, settled, controller.signal, root);
  const state = stateControls(binding);
  const api: DocControls = {
    ...selectionControls(binding),
    restore: state.restore,
    snapshot: () => ({ ...structuredClone(doc), ...state.snapshot() }),
  };
  return { api, stop: () => controller.abort() };
}

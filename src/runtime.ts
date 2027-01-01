import { ViewerSelections } from "./runtime-selection.js";
import type { Connection, Dataset } from "./client.js";
import { sqlConnection } from "./sql/connection.js";
import { recordedTable } from "./runtime-table.js";

export type ViewerConnection = Pick<Connection, "arrow" | "sources"> & {
  /** Accept Arrow IPC bytes or their standard Base64 representation. */
  loadTable(name: string, ipc: Uint8Array | string, options: { schema: string }): Promise<void>;
  releaseSchema(schema: string): Promise<void>;
  dispose(): void;
};
export type ViewerOptions = {
  /** Credits from the recorded document. These URLs are never opened. */
  sources?: readonly Dataset[];
  signal?: AbortSignal;
};

/**
 * Run Mosaic's SQL against recorded, inline and per-view temporary tables only.
 * No dataset resolver, storage client, worker or external database is loaded.
 * Use one instance per embed and dispose it after finalizing the view.
 */
export function viewerConnection({ sources = [], signal }: ViewerOptions = {}): ViewerConnection {
  signal?.throwIfAborted();
  const connection = sqlConnection({ tables: {}, sources: structuredClone([...sources]) }, { signal, castDecimalToDouble: false, selections: new ViewerSelections() });
  const dispose = () => {
    signal?.removeEventListener("abort", dispose);
    connection.dispose();
  };
  signal?.addEventListener("abort", dispose, { once: true });
  return {
    arrow: connection.arrow,
    releaseSchema: connection.releaseSchema,
    sources: connection.sources,
    async loadTable(name, ipc, { schema }) {
      connection.load(name, recordedTable(ipc), schema);
    },
    dispose,
  };
}

/** License attached to a data source. */
export type License = { id?: string; title?: string; url?: string };

/** Source credits carried by a recording. A catalog URL is metadata, never fetched by the viewer. */
export type Dataset = {
  qualified_name: string;
  title?: string;
  page_url?: string;
  licenses?: License[];
  catalog_url: string;
  versioned_catalog_url?: string;
};

/** Minimal contract for running a view against an external Arrow source. */
export type ArrowConnection = {
  /**
   * Run SQL and return the result as Arrow IPC stream bytes, with its column types kept (also for no rows). With
   * `schema`, tables the SQL creates without a schema go to that schema of the in-memory database, which is created
   * when missing, and names without a schema are looked up there first: pages with several documents keep their
   * tables apart. This is what Mosaic's Connector returns.
   */
  arrow: (sql: string, options?: { schema?: string }) => Promise<Uint8Array>;
};

export type SourceConnection = ArrowConnection & {
  /** Source credits, optionally restricted to datasets used by this SQL. */
  sources: (sql?: string) => Promise<Dataset[]>;
};

export type TableConnection = ArrowConnection & {
  /** Insert a recorded Arrow IPC stream into a private document schema. */
  loadTable: (name: string, ipc: Uint8Array, options: { schema: string }) => Promise<void>;
  releaseSchema?: (schema: string) => Promise<void>;
};

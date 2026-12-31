import type { ScannableDataSource } from "squirreling";

export type Row = Record<string, unknown>;
export type Rows = Row[];
export type Types = Record<string, string>;
export type ScanTable = ScannableDataSource & { types: Types };
export type Tables = Record<string, Rows | ScanTable>;

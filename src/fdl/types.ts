import type { ScannableDataSource } from "squirreling";

export type Row = Record<string, unknown>;
export type Rows = Row[];
export type Types = Record<string, string>;
export type EmptyTable = ScannableDataSource & { types: Types };
export type Tables = Record<string, Rows | EmptyTable>;

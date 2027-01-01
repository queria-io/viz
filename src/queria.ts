/** Queria's browser connection, independent of the UI and map packages. */
export { closeAll, connect, type Connection, type ConnectOptions } from "./queria/client.js";
export { shareLink, sharePayload } from "./queria/share.js";
export type { Declared } from "./queria/datasets.js";
export type { Dataset, License, TableConnection } from "./connection.js";

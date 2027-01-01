import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { type Connection, type ConnectOptions, connect } from "../queria.js";

const Context = createContext<Connection | null>(null);

/** Declare the datasets for the components below: <QueriaProvider datasets={["queria/e_stat"]}>. */
export const QueriaProvider = ({ children, ...options }: ConnectOptions & { children: ReactNode }) => {
  // JSON drops functions, so a token function is keyed by its presence and called through a ref:
  // a new function on each render keeps the connection, and the latest one is called.
  const { token } = options;
  const latest = useRef(token);
  latest.current = token;
  const key = JSON.stringify({ ...options, token: typeof token === "function" ? "function" : token });
  const conn = useMemo(
    () =>
      connect({
        ...options,
        token:
          typeof token === "function"
            ? async () => {
                const t = latest.current;
                if (t === undefined) throw new Error("The token was removed");
                return typeof t === "function" ? t() : t;
              }
            : token,
      }),
    [key],
  );
  return <Context.Provider value={conn}>{children}</Context.Provider>;
};

export const useQueria = (): Connection => {
  const conn = useContext(Context);
  if (!conn) throw new Error("Wrap the component in <QueriaProvider datasets={[...]}>");
  return conn;
};

export type QueryState<T> =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; rows: T[] }
  | { status: "error"; error: unknown };

/** Run SQL and re-run it when the SQL changes. Pass null to skip; the state is then idle. */
export const useQuery = <T = Record<string, unknown>,>(sql: string | null): QueryState<T> => {
  const conn = useQueria();
  const [state, setState] = useState<QueryState<T>>(sql === null ? { status: "idle" } : { status: "loading" });
  useEffect(() => {
    if (sql === null) {
      setState({ status: "idle" });
      return;
    }
    let alive = true;
    setState({ status: "loading" });
    conn.sql<T>(sql).then(
      (rows) => alive && setState({ status: "done", rows }),
      (error: unknown) => alive && setState({ status: "error", error }),
    );
    return () => {
      alive = false;
    };
  }, [conn, sql]);
  return state;
};

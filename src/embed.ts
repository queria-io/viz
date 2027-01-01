import { renderDoc, type Doc, type Recorded, type RenderedDoc, type DocControls } from "./viewer.js";
import { hasMap } from "./mosaic/doc.js";
import { viewerConnection } from "./runtime.js";

type SnapshotView = Pick<RenderedDoc, "snapshot">;
export type ExportOptions = {
  /** Full tables may contain rows hidden by the current selection. Only use public data. */
  recorded?: Recorded;
  /** URL at which the caller will host the returned HTML. */
  frameUrl: string;
  /** Browser-ready ESM bundle of @queria-io/viz/embed. */
  moduleUrl: string;
  /** Exact origin permitted to control the frame. Omit for a standalone viewer. */
  parentOrigin?: string;
};

function url(value: string) {
  const parsed = new URL(value);
  if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password)
    throw Error("Expected an HTTP(S) URL without credentials");
  return parsed;
}

function origin(value: string) {
  if (url(value).origin !== value) throw Error("Expected an exact parent origin");
  return value;
}

function json(value: unknown) {
  return JSON.stringify(value, (_, v) => {
    if (typeof v === "function" || typeof v === "symbol" || (typeof v === "number" && !Number.isFinite(v)))
      throw Error("Dashboard must contain JSON values");
    return v;
  }).replaceAll("<", "\\u003c");
}

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Generate files locally. Nothing is uploaded. Only include the tables referenced by the snapshot. */
export function exportDashboard(view: SnapshotView, options: ExportOptions) {
  const doc = view.snapshot();
  if (doc.blocks.some(block => block.type === "spec" && hasMap(block.spec)))
    throw Error("Dashboard export does not include a map renderer");
  const names = Object.keys(doc.data ?? {});
  const tables = Object.fromEntries(names.map(name => {
    const table = options.recorded?.tables;
    if (doc.data![name].type !== "table" || !table || !Object.hasOwn(table, name) || !table[name])
      throw Error(`Expected a complete recorded table for "${name}"`);
    return [name, table[name]];
  }));
  const data = names.length ? { tables, versions: options.recorded!.versions, answers: {} } : undefined;
  const parent = options.parentOrigin === undefined ? undefined : origin(options.parentOrigin);
  const code = (allow?: string) => [
    `import { mountDashboard } from ${json(url(options.moduleUrl).href)};`,
    `export const view = await mountDashboard(document.getElementById("dashboard"), JSON.parse(${json(json({ doc, recorded: data, parentOrigin: allow }))}));`,
  ].join("\n");
  const title = escape(doc.title || "Queria dashboard");
  const html = `<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<main id="dashboard"></main>
<footer><a href="https://queria.io/" target="_blank" rel="noopener noreferrer">Queria</a></footer>
<script type="module">${code(parent)}</script>`;
  const iframe = `<iframe title="${title}" src="${escape(url(options.frameUrl).href)}" width="100%" height="600"></iframe>`;
  return { javascript: code(), html, iframe };
}

const hello = "queria-viz:connect:1";
const ready = "queria-viz:ready:1";

function serve(view: DocControls, allowed: string) {
  let disconnect = () => {};
  const receive = (event: MessageEvent) => {
    if (event.origin !== allowed || event.source !== window.parent || event.data !== hello) return;
    const port = event.ports[0];
    if (!port) return;
    disconnect();
    const unsubscribe = view.subscribe(name => port.postMessage({ change: name }));
    disconnect = () => { unsubscribe(); port.close(); };
    let queue = Promise.resolve();
    port.onmessage = ({ data }) => {
      if (data?.method === "close") return disconnect();
      const id = data?.id;
      if (!Number.isSafeInteger(id)) return;
      queue = queue.then(async () => {
        try {
          const [a, b] = data.args;
          let result;
          switch (data.method) {
            case "select": await view.select(a, b); break;
            case "clear": await view.clear(a); break;
            case "setParam": await view.setParam(a, b); break;
            case "restore": await view.restore(a); break;
            case "snapshot": result = view.snapshot(); break;
            default: throw Error("Unknown dashboard operation");
          }
          port.postMessage({ id, result });
        } catch (error) {
          port.postMessage({ id, error: String(error) });
        }
      });
    };
    port.postMessage({ ready: true });
  };
  window.addEventListener("message", receive);
  window.parent.postMessage(ready, allowed);
  return () => { window.removeEventListener("message", receive); disconnect(); };
}

export async function mountDashboard(el: HTMLElement, options: Pick<ExportOptions, "recorded" | "parentOrigin"> & { doc: Doc }) {
  const allowed = options.parentOrigin === undefined ? undefined : origin(options.parentOrigin);
  const lifetime = new AbortController();
  const view = await renderDoc(el, options.doc, {
    recorded: options.recorded,
    tableConnection: () => viewerConnection({ signal: lifetime.signal }),
  }).catch(error => { lifetime.abort(); throw error; });
  function finalize() {
    view.finalize();
    lifetime.abort();
  }
  try {
    await view.settled();
    const stop = allowed && window.parent !== window ? serve(view, allowed) : undefined;
    return { ...view, finalize() { stop?.(); finalize(); } };
  } catch (error) {
    finalize();
    throw error;
  }
}

export type DashboardClient = Omit<DocControls, "snapshot"> & { snapshot(): Promise<Doc>; close(): void };

/** Connect one controller per iframe. Reconnect after navigating or reloading the frame. */
export function connectDashboard(frame: HTMLIFrameElement, { timeout = 10000 } = {}): Promise<DashboardClient> {
  const target = frame.contentWindow;
  if (!target || frame.hasAttribute("srcdoc")) throw Error("Expected a mounted iframe with a URL");
  const remote = url(frame.src).origin;
  return new Promise((resolve, reject) => {
    let port: MessagePort;
    let sequence = 0;
    let closed = false;
    const listeners = new Set<(name: string) => void>();
    const pending = new Map<number, { resolve: (value: unknown) => void; reject: (e: Error) => void; timer: number }>();
    function request<T = void>(method: string, ...args: unknown[]): Promise<T> {
      return new Promise((ok, fail) => {
        if (closed) return fail(Error("Dashboard connection closed"));
        const id = ++sequence;
        port.postMessage({ id, method, args });
        const timer = window.setTimeout(() => {
          pending.delete(id);
          fail(Error("Dashboard request timed out"));
        }, timeout);
        pending.set(id, { resolve: value => ok(value as T), reject: fail, timer });
      });
    }
    function cleanup() {
      window.removeEventListener("message", announced);
      window.clearTimeout(timer);
    }
    function close() {
      if (closed) return;
      closed = true;
      cleanup();
      port.postMessage({ method: "close" });
      port.close();
      listeners.clear();
      for (const item of pending.values()) {
        window.clearTimeout(item.timer);
        item.reject(Error("Dashboard connection closed"));
      }
      pending.clear();
    }
    function connect() {
      port?.close();
      const channel = new MessageChannel();
      port = channel.port1;
      port.onmessage = ({ data }) => {
        if (data.ready) {
          cleanup();
          resolve({
            select: (name, points) => request("select", name, points),
            clear: name => request("clear", name),
            setParam: (name, value) => request("setParam", name, value),
            restore: saved => request("restore", { params: saved.params }),
            snapshot: () => request<Doc>("snapshot"),
            subscribe(listener) {
              if (closed) throw Error("Dashboard connection closed");
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
            close,
          });
        } else if (typeof data.change === "string") {
          for (const listener of listeners) listener(data.change);
        } else {
          const item = pending.get(data.id);
          if (!item) return;
          pending.delete(data.id);
          window.clearTimeout(item.timer);
          if (data.error) item.reject(Error(data.error));
          else item.resolve(data.result);
        }
      };
      target!.postMessage(hello, remote, [channel.port2]);
    }
    function announced(event: MessageEvent) {
      if (event.origin === remote && event.source === target && event.data === ready) connect();
    }
    const timer = window.setTimeout(() => { close(); reject(Error("Dashboard connection timed out")); }, timeout);
    window.addEventListener("message", announced);
    connect();
  });
}

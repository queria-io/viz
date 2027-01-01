import { useEffect, useRef, useState } from "react";
import type { Dataset } from "../connection.js";
import { attributionHtml } from "../render/attribution.js";
import type { Recorded } from "../mosaic/connector.js";
import { renderDoc, type Doc as DocValue, type RenderDocOptions } from "../mosaic/with-map.js";
import { useQueria } from "./query.js";

/**
 * A document whose blocks share Mosaic's data and params, with the datasets of <QueriaProvider> and their sources under
 * it. With `recorded`, recorded queries are answered without DuckDB.
 */
export const Doc = ({ doc, recorded, ...options }: { doc: DocValue; recorded?: Recorded } & Omit<RenderDocOptions, "connection" | "recorded">) => {
  const conn = useQueria();
  const ref = useRef<HTMLDivElement>(null);
  const [sources, setSources] = useState<Dataset[]>([]);
  useEffect(() => {
    let alive = true;
    conn.sources().then((s) => alive && setSources(s), () => alive && setSources([]));
    return () => {
      alive = false;
    };
  }, [conn]);
  const key = JSON.stringify([doc, options.defaultTheme]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let finalize: (() => void) | null = null;
    let alive = true;
    renderDoc(el, doc, { ...options, connection: conn, recorded }).then(
      (d) => (alive ? (finalize = d.finalize) : d.finalize()),
      (e: unknown) => alive && (el.textContent = e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
      finalize?.();
    };
    // The document and the default theme are compared by their JSON, so equal objects made on each render draw once.
  }, [conn, key, recorded, options.theme, options.locale, options.record, options.cooperativeGestures, options.mapKey, options.preferLiteBasemap]);
  return (
    <div>
      <div ref={ref} />
      <div dangerouslySetInnerHTML={{ __html: attributionHtml(sources) }} />
    </div>
  );
};

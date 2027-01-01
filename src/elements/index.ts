import { connect } from "../queria.js";
import { parseDatasets } from "../queria/datasets.js";
import { attributionHtml } from "../render/attribution.js";
import { esc } from "../render/escape.js";
import { poweredByHtml } from "../render/poweredBy.js";
import { renderDoc } from "../mosaic/with-map.js";

/** The theme attribute: light, dark, or unset to follow the page's text color. */
const themeOf = (value: string | null): "light" | "dark" | undefined => (value === "light" || value === "dark" ? value : undefined);

/** A line of text in place of the drawing. Errors keep their line breaks. */
const note = (text: string): string =>
  `<p class="queria-note" style="margin:0;white-space:pre-wrap;font:13px/1.5 system-ui,sans-serif;color:#737373">${esc(text)}</p>`;

/** <queria-powered-by> */
export class QueriaPoweredBy extends HTMLElement {
  connectedCallback() {
    this.innerHTML = poweredByHtml();
  }
}

/**
 * <queria-doc datasets="queria/reinfolib" doc='{"data": {...}, "params": {...}, "blocks": [...]}'>
 * Draws a document: its blocks share Mosaic's data and params, so a selection in one filters the others. `src` loads
 * the document from a URL instead, and `recorded` loads recorded answers from a URL, so the first view needs no DuckDB.
 * `cooperative-gestures` keeps the wheel and one finger for scrolling the page over its maps.
 * The sources of the datasets are shown under it.
 */
export class QueriaDoc extends HTMLElement {
  static observedAttributes = ["datasets", "doc", "src", "recorded", "api-url", "theme", "cooperative-gestures", "map-key", "prefer-lite-basemap"];
  #run = 0;
  #pending = false;
  #finalize: (() => void) | null = null;

  connectedCallback() {
    this.#schedule();
  }

  attributeChangedCallback() {
    if (this.isConnected) this.#schedule();
  }

  /** Draw once per task: an upgrade calls attributeChangedCallback for every attribute, then connectedCallback. */
  #schedule() {
    if (this.#pending) return;
    this.#pending = true;
    queueMicrotask(() => {
      this.#pending = false;
      if (this.isConnected) void this.#draw();
    });
  }

  disconnectedCallback() {
    this.#run++;
    this.#finalize?.();
    this.#finalize = null;
  }

  async #draw() {
    const attr = (name: string) => this.getAttribute(name);
    const run = ++this.#run;
    this.#finalize?.();
    this.#finalize = null;
    this.innerHTML = note("Loading…");
    try {
      const fetchJson = async (url: string) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${url}: ${res.status}`);
        return res.json();
      };
      const [doc, recorded] = await Promise.all([
        attr("src") ? fetchJson(attr("src") ?? "") : JSON.parse(attr("doc") ?? "null"),
        attr("recorded") ? fetchJson(attr("recorded") ?? "") : undefined,
      ]);
      if (!doc) return;
      const conn = connect({ datasets: parseDatasets(attr("datasets") ?? ""), apiUrl: attr("api-url") ?? undefined });
      const sources = await conn.sources();
      if (run !== this.#run) return;
      this.innerHTML = `<div></div>${attributionHtml(sources)}`;
      const drawn = await renderDoc(this.firstElementChild as HTMLElement, doc, {
        connection: conn,
        recorded,
        theme: themeOf(attr("theme")),
        cooperativeGestures: attr("cooperative-gestures") !== null,
        preferLiteBasemap: attr("prefer-lite-basemap") !== null,
        mapKey: attr("map-key") ?? undefined,
      });
      if (run !== this.#run) return drawn.finalize();
      this.#finalize = drawn.finalize;
    } catch (e) {
      if (run === this.#run) this.innerHTML = note(e instanceof Error ? e.message : String(e));
    }
  }
}

const elements = { "queria-doc": QueriaDoc, "queria-powered-by": QueriaPoweredBy };

/** Register the custom elements. Safe to call more than once. */
export const defineElements = (): void =>
  Object.entries(elements).forEach(([name, cls]) => customElements.get(name) ?? customElements.define(name, cls));

declare global {
  interface HTMLElementTagNameMap {
    "queria-doc": QueriaDoc;
    "queria-powered-by": QueriaPoweredBy;
  }
}

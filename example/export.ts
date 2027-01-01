import { exportDashboard, type ExportOptions } from "../src/embed.js";
import type { RenderedDoc } from "../src/viewer.js";

/** Attach to a separate container beside a dashboard of public data. */
export function exportButtons(container: HTMLElement, view: RenderedDoc, options: ExportOptions) {
  const status = document.createElement("output");
  function button(label: string, run: () => Promise<string> | string) {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = label;
    el.onclick = async () => {
      try {
        status.textContent = await run();
      } catch (error) {
        status.textContent = String(error);
      }
    };
    return el;
  }
  const copy = button("Copy JavaScript", async () => {
    await navigator.clipboard.writeText(exportDashboard(view, options).javascript);
    return "JavaScript copied.";
  });
  const save = button("Download HTML", () => {
    const { html } = exportDashboard(view, options);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    link.download = "chart.html";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    return `Host this file at ${options.frameUrl} before embedding it.`;
  });
  const embed = button("Copy iframe", async () => {
    await navigator.clipboard.writeText(exportDashboard(view, options).iframe);
    return "Copied. The iframe opens the last HTML hosted at the specified URL.";
  });
  container.replaceChildren("Exports include all rows, even hidden ones. ", copy, save, embed, status);
}

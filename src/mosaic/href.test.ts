// @vitest-environment jsdom
import { expect, it } from "vitest";
import { renderSpec } from "./doc.js";

const hrefs = (el: Element) => [...el.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? a.getAttribute("xlink:href"));

it("draws links to web pages, mail and phone numbers only", async () => {
  const urls = ["https://example.com/", "/datasets", "mailto:a@example.com", "tel:0312345678", "ftp://example.com/", "data:text/plain,a"];
  const el = document.body.appendChild(document.createElement("div"));
  const drawn = await renderSpec(el, { plot: [{ mark: "dot", data: urls.map((u, x) => ({ x, u })), x: "x", href: "u" }] });
  await drawn.settled();
  expect(hrefs(el)).toEqual([...urls.slice(0, 4), null, null]);

  const added = document.createElementNS("http://www.w3.org/2000/svg", "a");
  added.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", "ftp://example.com/");
  el.querySelector("svg")?.append(added);
  await Promise.resolve();
  expect(hrefs(el).at(-1)).toBeNull();
});

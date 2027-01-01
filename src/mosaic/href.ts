// The links a plot draws from its `href` channel open web pages, mail and phone numbers.
const SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);
const HREFS = ["href", "xlink:href"];

const opens = (href: string): boolean => URL.canParse(href, document.baseURI) && SCHEMES.has(new URL(href, document.baseURI).protocol);

const keep = (root: Element): void =>
  [root, ...root.querySelectorAll("a")]
    .filter((el) => el.localName === "a")
    .forEach((a) => HREFS.filter((name) => a.hasAttribute(name) && !opens(a.getAttribute(name) ?? "")).forEach((name) => a.removeAttribute(name)));

/** Keep only the links with those schemes, now and each time a plot is drawn again. */
export const keepLinks = (element: Element): (() => void) => {
  keep(element);
  const observer = new MutationObserver((records) =>
    records.forEach(({ target, addedNodes }) => [target, ...addedNodes].forEach((n) => n instanceof Element && keep(n))),
  );
  observer.observe(element, { subtree: true, childList: true, attributes: true, attributeFilter: HREFS });
  return () => observer.disconnect();
};

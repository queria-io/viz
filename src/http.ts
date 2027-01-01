/** The hint for a request the page could not make. Blocked requests and unreachable hosts look the same to a page. */
export const blockedHint = (origin: string): string =>
  `Could not reach ${origin}. If the page has a Content Security Policy, allow ${origin} in connect-src`;

/** fetch, with an error that names the origin when the request cannot be made. */
export const fetchFrom = (url: string, init?: RequestInit): Promise<Response> =>
  fetch(url, init).catch((e: unknown) => {
    throw new Error(blockedHint(new URL(url).origin), { cause: e });
  });

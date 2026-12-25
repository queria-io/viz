// Mosaic's search box with a placeholder in the page's language, where Mosaic 0.35.1 writes "Query" and has no option for it.
import type { MosaicClient } from "@uwdata/mosaic-core";
import { Search } from "@uwdata/mosaic-inputs";

type SearchOptions = NonNullable<ConstructorParameters<typeof Search>[0]>;

export const queriaSearch = (coordinator: { connect(c: MosaicClient): unknown }, options: SearchOptions, locale?: string): HTMLElement => {
  const client = new Search(options);
  client.searchbox.placeholder = locale?.startsWith("ja") ? "検索" : "Search";
  coordinator.connect(client);
  return client.element;
};

// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { queriaSearch } from "./search.js";

const placeholder = (locale?: string) =>
  queriaSearch({ connect: () => undefined }, { column: "name", label: "Name" }, locale).querySelector("input")?.placeholder;

describe("queriaSearch", () => {
  it("has a placeholder in the page's language", () => {
    expect(placeholder("ja")).toBe("検索");
    expect(placeholder("en-US")).toBe("Search");
    expect(placeholder()).toBe("Search");
  });
});

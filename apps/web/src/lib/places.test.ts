import { describe, expect, it } from "vitest";

import { normalizePlaceName, placesUrl, placeUrl } from "./places";

describe("normalizePlaceName", () => {
  it("trims edges and collapses repeated internal whitespace", () => {
    expect(normalizePlaceName("  Boston,   Massachusetts  ")).toBe("Boston, Massachusetts");
    expect(normalizePlaceName("   ")).toBe("");
  });
});

describe("places URL helpers", () => {
  it("builds clean archive-scoped URLs and omits empty parameters", () => {
    expect(placesUrl("tree-1")).toBe("/trees/tree-1/places");
    expect(placesUrl("tree-1", { q: "Boston", page: undefined })).toBe(
      "/trees/tree-1/places?q=Boston",
    );
    expect(placeUrl("tree-1", "place-1")).toBe("/trees/tree-1/places/place-1");
    expect(placeUrl("tree-1", "place-1", { merged: "1", error: undefined })).toBe(
      "/trees/tree-1/places/place-1?merged=1",
    );
  });
});

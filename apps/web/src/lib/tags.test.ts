import { describe, expect, it } from "vitest";

import { normalizeTagName, tagsUrl } from "./tags";

describe("normalizeTagName", () => {
  it("trims, collapses internal whitespace, and lowercases", () => {
    expect(normalizeTagName("  Summer   Vacation  ")).toBe("summer vacation");
    expect(normalizeTagName("WWII")).toBe("wwii");
    expect(normalizeTagName("   ")).toBe("");
  });
});

describe("tagsUrl", () => {
  it("builds base and filtered URLs while omitting empty params", () => {
    expect(tagsUrl("t1")).toBe("/trees/t1/tags");
    expect(tagsUrl("t1", { q: "summer", saved: undefined, size: "100" })).toBe(
      "/trees/t1/tags?q=summer&size=100",
    );
  });
});

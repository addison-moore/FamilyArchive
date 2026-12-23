import { describe, expect, it } from "vitest";

import { isOcrEligible, resolveOcrPageCap } from "./ocr";

describe("isOcrEligible", () => {
  it("targets PDFs and scanned documents only", () => {
    expect(isOcrEligible("pdf")).toBe(true);
    expect(isOcrEligible("document")).toBe(true);
    expect(isOcrEligible("photo")).toBe(false);
    expect(isOcrEligible("video")).toBe(false);
    expect(isOcrEligible("audio")).toBe(false);
  });
});

describe("resolveOcrPageCap", () => {
  it("caps known page counts at maxPages when positive", () => {
    expect(resolveOcrPageCap(250, 200)).toBe(200);
    expect(resolveOcrPageCap(200, 200)).toBe(200);
    expect(resolveOcrPageCap(12, 200)).toBe(12);
  });

  it("treats maxPages <= 0 as unlimited", () => {
    expect(resolveOcrPageCap(500, 0)).toBe(500);
    expect(resolveOcrPageCap(50, -1)).toBe(50);
  });

  it("handles unknown page counts and zero-page inputs cleanly", () => {
    expect(resolveOcrPageCap(null, 200)).toBe(200);
    expect(resolveOcrPageCap(null, 0)).toBeNull();
    expect(resolveOcrPageCap(0, 200)).toBe(0);
    expect(resolveOcrPageCap(0, 0)).toBe(0);
  });
});

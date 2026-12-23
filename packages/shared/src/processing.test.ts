import { describe, expect, it } from "vitest";

import { needsImagePreview, PREVIEW_SIZE } from "./processing";

describe("needsImagePreview", () => {
  it("always generates previews for non-browser-renderable formats", () => {
    expect(needsImagePreview("image/heic", 800, 600)).toBe(true);
    expect(needsImagePreview("image/heif", 400, 300)).toBe(true);
    expect(needsImagePreview("image/tiff", 1000, 1000)).toBe(true);
    expect(needsImagePreview("image/heic", undefined, undefined)).toBe(true);
  });

  it("generates previews when either dimension exceeds PREVIEW_SIZE", () => {
    expect(needsImagePreview("image/jpeg", PREVIEW_SIZE + 1, 1000)).toBe(true);
    expect(needsImagePreview("image/png", 1000, PREVIEW_SIZE + 1)).toBe(true);
    expect(needsImagePreview("image/webp", 4000, 3000)).toBe(true);
  });

  it("skips previews for browser-renderable images within PREVIEW_SIZE", () => {
    expect(needsImagePreview("image/jpeg", PREVIEW_SIZE, PREVIEW_SIZE)).toBe(false);
    expect(needsImagePreview("image/png", 1200, 900)).toBe(false);
    expect(needsImagePreview("image/webp", 800, 600)).toBe(false);
    expect(needsImagePreview("image/jpeg", undefined, undefined)).toBe(false);
  });
});

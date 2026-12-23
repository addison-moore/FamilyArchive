import { describe, expect, it } from "vitest";

import { isHeifMime } from "./image-input";

describe("isHeifMime", () => {
  it("recognizes HEIC and HEIF MIME types and excludes standard formats", () => {
    expect(isHeifMime("image/heic")).toBe(true);
    expect(isHeifMime("image/heif")).toBe(true);
    expect(isHeifMime("image/jpeg")).toBe(false);
    expect(isHeifMime("image/png")).toBe(false);
    expect(isHeifMime("image/tiff")).toBe(false);
  });
});

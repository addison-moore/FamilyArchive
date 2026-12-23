import { describe, expect, it } from "vitest";

import { isHealthTimestampFresh, WORKER_HEALTH_MAX_AGE_MS } from "./health";

describe("isHealthTimestampFresh", () => {
  it("accepts timestamps within the freshness window", () => {
    const now = 1_700_000_000_000;
    expect(isHealthTimestampFresh(now, now)).toBe(true);
    expect(isHealthTimestampFresh(now - 15_000, now)).toBe(true);
    expect(isHealthTimestampFresh(now - WORKER_HEALTH_MAX_AGE_MS + 1, now)).toBe(true);
  });

  it("rejects stale or invalid timestamps", () => {
    const now = 1_700_000_000_000;
    expect(isHealthTimestampFresh(now - WORKER_HEALTH_MAX_AGE_MS, now)).toBe(false);
    expect(isHealthTimestampFresh(now - 120_000, now)).toBe(false);
    expect(isHealthTimestampFresh(Number.NaN, now)).toBe(false);
  });
});

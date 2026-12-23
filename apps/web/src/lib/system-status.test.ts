import { describe, expect, it } from "vitest";

import {
  isKnownQueueName,
  STATUS_QUEUES,
  summarizeQueueHealth,
  truncateErrorReason,
  type QueueStatus,
} from "./system-status";

function makeQueue(overrides: Partial<QueueStatus> = {}): QueueStatus {
  return {
    name: "media",
    label: "Media processing",
    category: "core",
    waiting: 0,
    active: 0,
    delayed: 0,
    failed: 0,
    completed: 0,
    workers: 1,
    recentFailed: [],
    ...overrides,
  };
}

describe("isKnownQueueName", () => {
  it("accepts all registered queues and rejects arbitrary names", () => {
    for (const q of STATUS_QUEUES) {
      expect(isKnownQueueName(q.name)).toBe(true);
    }
    expect(isKnownQueueName("unknown-queue")).toBe(false);
    expect(isKnownQueueName("")).toBe(false);
  });
});

describe("truncateErrorReason", () => {
  it("collapses whitespace and truncates long messages cleanly", () => {
    expect(truncateErrorReason("  line one\n  line two  ")).toBe("line one line two");
    expect(truncateErrorReason(undefined)).toBe("Unknown error");
    const long = "a".repeat(50);
    expect(truncateErrorReason(long, 10)).toBe(`${"a".repeat(9)}…`);
  });
});

describe("summarizeQueueHealth", () => {
  it("aggregates totals and detects connected workers", () => {
    const summary = summarizeQueueHealth([
      makeQueue({ waiting: 2, active: 1, failed: 3, workers: 1 }),
      makeQueue({ name: "ocr", waiting: 4, delayed: 1, failed: 0, workers: 0 }),
      makeQueue({ name: "email", workers: null }),
    ]);
    expect(summary).toEqual({
      totalWaiting: 6,
      totalActive: 1,
      totalDelayed: 1,
      totalFailed: 3,
      connectedQueueCount: 1,
      workerActive: true,
    });
  });

  it("marks workerActive false when no queue reports a connected worker", () => {
    const summary = summarizeQueueHealth([
      makeQueue({ workers: 0 }),
      makeQueue({ name: "ocr", workers: null }),
    ]);
    expect(summary.workerActive).toBe(false);
    expect(summary.connectedQueueCount).toBe(0);
  });
});

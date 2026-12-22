import { describe, expect, it } from "vitest";

import {
  collectPersonSourceIds,
  importsUrl,
  parseGedcomHeaderSummary,
  parseSourceStats,
  parseSourceWarnings,
} from "./sources";

describe("parseSourceStats", () => {
  it("extracts non-negative integer counts", () => {
    expect(parseSourceStats({ people: 42, relationships: 60 })).toEqual({
      people: 42,
      relationships: 60,
    });
    expect(parseSourceStats({ people: 0, relationships: 0 })).toEqual({
      people: 0,
      relationships: 0,
    });
  });

  it("returns nulls for malformed or negative values", () => {
    expect(parseSourceStats(null)).toEqual({ people: null, relationships: null });
    expect(parseSourceStats({ people: -1, relationships: "10" })).toEqual({
      people: null,
      relationships: null,
    });
    expect(parseSourceStats({ people: 1.5 })).toEqual({ people: null, relationships: null });
  });
});

describe("parseSourceWarnings", () => {
  it("filters to non-empty strings", () => {
    expect(
      parseSourceWarnings({
        warnings: ["Skipped malformed line 4", "", "   ", 123, "Missing individual @I9@"],
      }),
    ).toEqual(["Skipped malformed line 4", "Missing individual @I9@"]);
  });

  it("handles missing or non-array warnings", () => {
    expect(parseSourceWarnings({})).toEqual([]);
    expect(parseSourceWarnings({ warnings: "oops" })).toEqual([]);
    expect(parseSourceWarnings(null)).toEqual([]);
  });
});

describe("parseGedcomHeaderSummary", () => {
  it("prefers SOUR.NAME over SOUR value and reads GEDC.VERS", () => {
    const metadata = {
      header: {
        level: 0,
        xref: null,
        tag: "HEAD",
        value: null,
        children: [
          {
            level: 1,
            xref: null,
            tag: "SOUR",
            value: "FTM",
            children: [
              { level: 2, xref: null, tag: "NAME", value: "Family Tree Maker", children: [] },
            ],
          },
          {
            level: 1,
            xref: null,
            tag: "GEDC",
            value: null,
            children: [{ level: 2, xref: null, tag: "VERS", value: "5.5.1", children: [] }],
          },
        ],
      },
    };
    expect(parseGedcomHeaderSummary(metadata)).toEqual({
      software: "Family Tree Maker",
      version: "5.5.1",
    });
  });

  it("falls back to SOUR value when NAME child is absent", () => {
    const metadata = {
      header: {
        tag: "HEAD",
        value: null,
        children: [
          { tag: "SOUR", value: "Ancestry.com", children: [] },
          { tag: "VERS", value: "5.5", children: [] },
        ],
      },
    };
    expect(parseGedcomHeaderSummary(metadata)).toEqual({
      software: "Ancestry.com",
      version: "5.5",
    });
  });

  it("returns nulls when header is missing", () => {
    expect(parseGedcomHeaderSummary({})).toEqual({ software: null, version: null });
    expect(parseGedcomHeaderSummary(null)).toEqual({ software: null, version: null });
  });
});

describe("collectPersonSourceIds", () => {
  it("returns primary source and distinct merged sources in order", () => {
    expect(
      collectPersonSourceIds("src-1", {
        merges: [
          { sourceId: " src-1 " },
          { sourceId: "src-2" },
          { sourceId: null },
          { sourceId: " src-2 " },
          { sourceId: "  src-3" },
        ],
      }),
    ).toEqual({ primaryId: "src-1", mergedIds: ["src-2", "src-3"] });
  });

  it("handles a manually created person who absorbed imported records", () => {
    expect(
      collectPersonSourceIds(null, {
        merges: [{ sourceId: "src-a" }, { sourceId: "src-b" }],
      }),
    ).toEqual({ primaryId: null, mergedIds: ["src-a", "src-b"] });
  });

  it("returns empty provenance for manual people with no merges", () => {
    expect(collectPersonSourceIds(null, {})).toEqual({ primaryId: null, mergedIds: [] });
    expect(collectPersonSourceIds("", null)).toEqual({ primaryId: null, mergedIds: [] });
  });
});

describe("importsUrl", () => {
  it("builds base and source-anchored URLs", () => {
    expect(importsUrl("tree-1")).toBe("/trees/tree-1/settings/imports");
    expect(importsUrl("tree-1", "src-abc_123")).toBe(
      "/trees/tree-1/settings/imports?source=src-abc_123#source-src-abc_123",
    );
  });

  it("drops unsafe characters in source ids", () => {
    expect(importsUrl("tree-1", "bad/../../id")).toBe("/trees/tree-1/settings/imports");
    expect(importsUrl("tree-1", "")).toBe("/trees/tree-1/settings/imports");
  });
});

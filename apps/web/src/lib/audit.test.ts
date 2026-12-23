import { auditLogs } from "@familyarchive/db";
import { and, eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { auditCategoryCondition, auditUrl, formerActorLabel, parseAuditCategory } from "./audit";

describe("parseAuditCategory", () => {
  it("accepts known categories and ignores unknown values", () => {
    expect(parseAuditCategory("people")).toBe("people");
    expect(parseAuditCategory("media")).toBe("media");
    expect(parseAuditCategory("archive")).toBe("archive");
    expect(parseAuditCategory("bogus")).toBeUndefined();
    expect(parseAuditCategory(undefined)).toBeUndefined();
  });
});

describe("auditUrl", () => {
  it("omits empty parameters and preserves active filters", () => {
    expect(auditUrl("t1")).toBe("/trees/t1/settings/audit");
    expect(auditUrl("t1", { category: "people", q: undefined, size: "100" })).toBe(
      "/trees/t1/settings/audit?category=people&size=100",
    );
  });
});

describe("auditCategoryCondition", () => {
  it("stays parenthesized inside an enclosing tree_id scope", () => {
    const query = new PgDialect().sqlToQuery(
      and(eq(auditLogs.treeId, "tree-1"), auditCategoryCondition("people"))!,
    ).sql;
    expect(query).toMatch(/^\("audit_logs"\."tree_id" = \$1 and \(.*\)\)$/s);
  });
});

describe("formerActorLabel", () => {
  it("reads the recorded formerActor string and ignores malformed metadata", () => {
    expect(formerActorLabel({ formerActor: "Ada (removed)" })).toBe("Ada (removed)");
    expect(formerActorLabel({ formerActor: 42 })).toBeNull();
    expect(formerActorLabel(null)).toBeNull();
  });
});

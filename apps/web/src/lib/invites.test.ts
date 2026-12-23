import { invites } from "@familyarchive/db";
import { and, eq } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { activeInviteCondition, isInviteActive, isInviteExhausted } from "./invites";

describe("invite use-limit helpers", () => {
  const now = new Date("2026-06-01T12:00:00Z");
  const future = new Date("2026-06-08T12:00:00Z");
  const past = new Date("2026-05-01T12:00:00Z");

  it("treats unlimited invites as never exhausted", () => {
    expect(isInviteExhausted({ maxUses: null, usedCount: 0 })).toBe(false);
    expect(isInviteExhausted({ maxUses: null, usedCount: 50 })).toBe(false);
  });

  it("treats single-use invites as exhausted once usedCount reaches maxUses", () => {
    expect(isInviteExhausted({ maxUses: 1, usedCount: 0 })).toBe(false);
    expect(isInviteExhausted({ maxUses: 1, usedCount: 1 })).toBe(true);
    expect(isInviteExhausted({ maxUses: 1, usedCount: 2 })).toBe(true);
  });

  it("checks revocation, expiry, and exhaustion together", () => {
    expect(
      isInviteActive({ revokedAt: null, expiresAt: future, maxUses: 1, usedCount: 0 }, now),
    ).toBe(true);
    expect(
      isInviteActive({ revokedAt: null, expiresAt: future, maxUses: 1, usedCount: 1 }, now),
    ).toBe(false);
    expect(
      isInviteActive({ revokedAt: now, expiresAt: future, maxUses: null, usedCount: 0 }, now),
    ).toBe(false);
    expect(
      isInviteActive({ revokedAt: null, expiresAt: past, maxUses: null, usedCount: 0 }, now),
    ).toBe(false);
  });

  it("parenthesizes the max_uses/used_count disjunction inside tree_id scope", () => {
    const query = new PgDialect().sqlToQuery(
      and(eq(invites.treeId, "tree-1"), activeInviteCondition(now))!,
    ).sql;
    expect(query).toContain(
      '("invites"."max_uses" is null or "invites"."used_count" < "invites"."max_uses")',
    );
  });
});

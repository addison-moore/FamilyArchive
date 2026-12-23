import { randomBytes } from "node:crypto";

import { getDb, invites } from "@familyarchive/db";
import { and, eq, gt, isNull, lt, or, sql, type SQL } from "drizzle-orm";

export const DEFAULT_INVITE_EXPIRY_DAYS = 7;

export function generateInviteToken(): string {
  return randomBytes(24).toString("base64url");
}

export type InviteRow = typeof invites.$inferSelect;

/** True when a capped invite (such as a single-use link) has used all its slots. */
export function isInviteExhausted(invite: Pick<InviteRow, "maxUses" | "usedCount">): boolean {
  return invite.maxUses !== null && invite.usedCount >= invite.maxUses;
}

/** True when an invite has not been revoked, expired, or exhausted. */
export function isInviteActive(
  invite: Pick<InviteRow, "revokedAt" | "expiresAt" | "maxUses" | "usedCount">,
  now = new Date(),
): boolean {
  return !invite.revokedAt && invite.expiresAt > now && !isInviteExhausted(invite);
}

/** SQL condition matching unrevoked, unexpired, non-exhausted invites. */
export function activeInviteCondition(now = new Date()): SQL {
  return and(
    isNull(invites.revokedAt),
    gt(invites.expiresAt, now),
    or(isNull(invites.maxUses), lt(invites.usedCount, invites.maxUses)),
  )!;
}

/** An invite that exists, hasn't been revoked, hasn't expired, and still has uses left. */
export async function getValidInvite(token: string): Promise<InviteRow | null> {
  const rows = await getDb().select().from(invites).where(eq(invites.token, token)).limit(1);
  const invite = rows[0];
  if (!invite || !isInviteActive(invite)) return null;
  return invite;
}

/**
 * Atomically claim one use of an invite inside a transaction. Postgres takes a
 * row lock on the `invites` row, so two concurrent acceptances of a single-use
 * link cannot both succeed.
 */
export async function consumeInvite(
  tx: Pick<ReturnType<typeof getDb>, "update">,
  inviteId: string,
  now = new Date(),
): Promise<boolean> {
  const updated = await tx
    .update(invites)
    .set({ usedCount: sql`${invites.usedCount} + 1` })
    .where(and(eq(invites.id, inviteId), activeInviteCondition(now)))
    .returning({ id: invites.id });
  return updated.length > 0;
}

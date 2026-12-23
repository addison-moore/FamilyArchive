"use server";

import { requireOwner, requireMemberRole } from "@familyarchive/auth";
import {
  archiveExports,
  getDb,
  invites,
  mediaItems,
  people,
  treeMemberships,
  trees,
} from "@familyarchive/db";
import { isTreeRole } from "@familyarchive/shared";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { recordAudit } from "@/lib/audit";
import { requestArchiveExport } from "@/lib/export";
import { renderBrandedEmail } from "@familyarchive/shared";
import { DEFAULT_INVITE_EXPIRY_DAYS, generateInviteToken } from "@/lib/invites";
import { enqueueEmail, enqueueTreeCleanup } from "@/lib/jobs";
import { getEnv, smtpConfigured } from "@familyarchive/config";

function settingsPath(treeId: string): string {
  return `/trees/${treeId}/settings`;
}

const updateTreeSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(200),
  description: z.string().trim().max(2000).optional(),
});

export async function updateTreeAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  await requireMemberRole(treeId, "admin");

  const parsed = updateTreeSchema.safeParse({
    name: formData.get("name"),
    description: String(formData.get("description") ?? "").trim() || undefined,
  });
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? "Invalid input";
    redirect(`${settingsPath(treeId)}?error=${encodeURIComponent(message)}`);
  }

  await getDb()
    .update(trees)
    .set({
      name: parsed.data.name,
      description: parsed.data.description ?? null,
      updatedAt: new Date(),
    })
    .where(eq(trees.id, treeId));
  revalidatePath(settingsPath(treeId));
}

const LAST_ADMIN_MESSAGE =
  "This archive would be left without an admin. Promote another member to admin first.";

/**
 * Guard against dropping an archive's last admin membership. Without it an
 * admin can demote or remove themselves and lock every member out: the settings
 * page, invites, public mode and suggestion review are all admin-gated, so only
 * the instance Owner could undo it.
 *
 * Expressed as a WHERE clause so no separate read can go stale; the caller treats
 * "no rows affected" as blocked. One statement alone is not enough, though: two
 * demotions running together each count the other's target as still an admin, and
 * both succeed. Callers therefore run it after `lockAdmins`, in one transaction.
 */
function notTheLastAdmin(treeId: string) {
  return sql`(
    ${treeMemberships.role} <> 'admin'
    or (select count(*) from ${treeMemberships} others
        where others.tree_id = ${treeId} and others.role = 'admin') > 1
  )`;
}

/** Serializes changes to who is an admin, so `notTheLastAdmin` counts committed state. */
function lockAdmins(treeId: string) {
  return sql`select 1 from ${treeMemberships} where tree_id = ${treeId} and role = 'admin' for update`;
}

/**
 * Explain a mutation that affected no rows. Only reached on the failure path, so
 * the extra read costs nothing in the normal case — but without it a membership
 * that a second browser tab already removed would report "this archive would be
 * left without an admin", which is simply untrue.
 */
async function membershipStillExists(treeId: string, membershipId: string): Promise<boolean> {
  const rows = await getDb()
    .select({ id: treeMemberships.id })
    .from(treeMemberships)
    .where(and(eq(treeMemberships.id, membershipId), eq(treeMemberships.treeId, treeId)))
    .limit(1);
  return rows.length > 0;
}

export async function changeMemberRoleAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const membershipId = String(formData.get("membershipId") ?? "");
  const role = String(formData.get("role") ?? "");
  const { user } = await requireMemberRole(treeId, "admin");
  if (!isTreeRole(role)) return;

  // treeId in the filter keeps the mutation tree-scoped.
  const updated = await getDb().transaction(async (tx) => {
    await tx.execute(lockAdmins(treeId));
    return tx
      .update(treeMemberships)
      .set({ role, updatedAt: new Date() })
      .where(
        and(
          eq(treeMemberships.id, membershipId),
          eq(treeMemberships.treeId, treeId),
          // Promoting to admin can never remove the last one.
          ...(role === "admin" ? [] : [notTheLastAdmin(treeId)]),
        ),
      )
      .returning({ id: treeMemberships.id });
  });
  if (updated.length === 0) {
    const message = (await membershipStillExists(treeId, membershipId))
      ? LAST_ADMIN_MESSAGE
      : "That member is no longer part of this archive.";
    redirect(`${settingsPath(treeId)}?error=${encodeURIComponent(message)}`);
  }
  await recordAudit({
    treeId,
    actorId: user.id,
    action: "membership.role_changed",
    targetType: "membership",
    targetId: membershipId,
    summary: `Changed a member's role to ${role}`,
  });
  revalidatePath(settingsPath(treeId));
}

export async function removeMemberAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const membershipId = String(formData.get("membershipId") ?? "");
  const { user } = await requireMemberRole(treeId, "admin");

  const removed = await getDb().transaction(async (tx) => {
    await tx.execute(lockAdmins(treeId));
    return tx
      .delete(treeMemberships)
      .where(
        and(
          eq(treeMemberships.id, membershipId),
          eq(treeMemberships.treeId, treeId),
          notTheLastAdmin(treeId),
        ),
      )
      .returning({ id: treeMemberships.id });
  });
  if (removed.length === 0) {
    const message = (await membershipStillExists(treeId, membershipId))
      ? LAST_ADMIN_MESSAGE
      : "That member is no longer part of this archive.";
    redirect(`${settingsPath(treeId)}?error=${encodeURIComponent(message)}`);
  }
  await recordAudit({
    treeId,
    actorId: user.id,
    action: "membership.removed",
    targetType: "membership",
    targetId: membershipId,
    summary: "Removed a member from the archive",
  });
  revalidatePath(settingsPath(treeId));
}

const createInviteSchema = z.object({
  role: z.string().refine(isTreeRole, "Invalid role"),
  expiresInDays: z.coerce.number().int().min(1).max(90).default(DEFAULT_INVITE_EXPIRY_DAYS),
  email: z.string().trim().toLowerCase().email().optional().or(z.literal("")),
});

export async function createInviteAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const { user } = await requireMemberRole(treeId, "admin");

  const parsed = createInviteSchema.safeParse({
    role: formData.get("role"),
    expiresInDays: formData.get("expiresInDays") || undefined,
    email: formData.get("email"),
  });
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? "Invalid input";
    redirect(`${settingsPath(treeId)}?error=${encodeURIComponent(message)}`);
  }

  const token = generateInviteToken();
  const email = parsed.data.email || null;
  const singleUse = formData.get("singleUse") === "on";
  const expiresAt = new Date(Date.now() + parsed.data.expiresInDays * 24 * 60 * 60 * 1000);

  await getDb()
    .insert(invites)
    .values({
      treeId,
      role: parsed.data.role,
      token,
      email,
      maxUses: singleUse ? 1 : null,
      createdBy: user.id,
      expiresAt,
    });

  let emailStatus = "";
  if (email) {
    if (smtpConfigured()) {
      const treeRows = await getDb()
        .select({ name: trees.name })
        .from(trees)
        .where(eq(trees.id, treeId))
        .limit(1);
      const treeName = treeRows[0]?.name ?? "a family archive";
      const inviteUrl = `${getEnv().APP_URL}/invite/${token}`;
      const inviter = user.name ?? user.email;
      // Best-effort: the invite exists either way, and the page shows its link.
      emailStatus = "&emailed=1";
      await enqueueEmail({
        to: email,
        subject: `You're invited to join "${treeName}" on FamilyArchive`,
        text:
          `${inviter} has invited you to join the family archive "${treeName}" on FamilyArchive ` +
          `as ${parsed.data.role}.\n\n` +
          `Open this link to join:\n${inviteUrl}\n\n` +
          `The invite expires on ${expiresAt.toDateString()}.`,
        html: renderBrandedEmail({
          heading: `You're invited to join "${treeName}"`,
          bodyLines: [
            `${inviter} has invited you to join the family archive "${treeName}" as ${parsed.data.role}.`,
          ],
          cta: { label: "Join the archive", url: inviteUrl },
          footerNote: `This ${singleUse ? "single-use " : ""}invite expires on ${expiresAt.toDateString()}.`,
        }),
      }).catch((error) => {
        console.error("invite: could not queue the email:", error);
        emailStatus = "&smtp=0";
      });
    } else {
      emailStatus = "&smtp=0";
    }
  }

  await recordAudit({
    treeId,
    actorId: user.id,
    action: "invite.created",
    targetType: "invite",
    summary: `Created a ${singleUse ? "single-use " : ""}${parsed.data.role} invite${email ? ` for ${email}` : ""}`,
  });
  redirect(`${settingsPath(treeId)}?invite=${encodeURIComponent(token)}${emailStatus}#invites`);
}

export async function revokeInviteAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const inviteId = String(formData.get("inviteId") ?? "");
  const { user } = await requireMemberRole(treeId, "admin");

  await getDb()
    .update(invites)
    .set({ revokedAt: new Date() })
    .where(and(eq(invites.id, inviteId), eq(invites.treeId, treeId)));
  await recordAudit({
    treeId,
    actorId: user.id,
    action: "invite.revoked",
    targetType: "invite",
    targetId: inviteId,
    summary: "Revoked an invite",
  });
  revalidatePath(settingsPath(treeId));
}

/** Kick off a full archive export (admin+). */
export async function requestArchiveExportAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const { user } = await requireMemberRole(treeId, "admin");
  await requestArchiveExport(treeId, user.id, formData.get("includeDeleted") === "on");
  revalidatePath(settingsPath(treeId));
}

/** Public read-only mode + indexing toggles (admin). Audited. */
export async function setPublicModeAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const { user } = await requireMemberRole(treeId, "admin");
  const isPublic = formData.get("isPublic") === "on";
  const allowIndexing = isPublic && formData.get("allowIndexing") === "on";

  await getDb()
    .update(trees)
    .set({ isPublic, allowIndexing, updatedAt: new Date() })
    .where(eq(trees.id, treeId));
  await recordAudit({
    treeId,
    actorId: user.id,
    action: "tree.public_mode_changed",
    targetType: "tree",
    targetId: treeId,
    summary: isPublic
      ? `Made the archive public (indexing ${allowIndexing ? "allowed" : "disallowed"})`
      : "Made the archive private",
  });
  revalidatePath(settingsPath(treeId));
}

export async function deleteTreeAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const confirmName = String(formData.get("confirmName") ?? "");
  const owner = await requireOwner();

  const treeRows = await getDb().select().from(trees).where(eq(trees.id, treeId)).limit(1);
  const tree = treeRows[0];
  if (!tree) redirect("/trees");
  if (confirmName !== tree.name) {
    redirect(
      `${settingsPath(treeId)}?error=${encodeURIComponent("Type the exact archive name to confirm deletion")}#danger`,
    );
  }

  // Which drivers hold this archive's bytes has to be read before the delete:
  // media/derivative/export rows cascade away with the tree, taking the only
  // record of every storage key with them. Exports count too: an export bundle
  // holds the whole archive, and one whose archive had no media used to stay on
  // disk forever. Enqueue only after the delete succeeds — sweeping storage for
  // an archive that still exists is worse than leaving bytes behind.
  const [mediaDrivers, exportDrivers, [peopleCountRow], [mediaCountRow]] = await Promise.all([
    getDb()
      .selectDistinct({ storageDriver: mediaItems.storageDriver })
      .from(mediaItems)
      .where(eq(mediaItems.treeId, treeId)),
    getDb()
      .selectDistinct({ storageDriver: archiveExports.storageDriver })
      .from(archiveExports)
      .where(eq(archiveExports.treeId, treeId)),
    getDb()
      .select({ total: count() })
      .from(people)
      .where(and(eq(people.treeId, treeId), isNull(people.deletedAt))),
    getDb()
      .select({ total: count() })
      .from(mediaItems)
      .where(and(eq(mediaItems.treeId, treeId), isNull(mediaItems.deletedAt))),
  ]);
  const drivers = new Set(
    [...mediaDrivers, ...exportDrivers].map((row) => (row.storageDriver === "s3" ? "s3" : "local")),
  );

  await getDb().delete(trees).where(eq(trees.id, treeId));

  // Keep an instance-level record (treeId = null) so archive deletions survive
  // the cascade and stay visible to the Owner on System status.
  const peopleCount = Number(peopleCountRow?.total ?? 0);
  const mediaCount = Number(mediaCountRow?.total ?? 0);
  await recordAudit({
    treeId: null,
    actorId: owner.id,
    action: "tree.deleted",
    targetType: "tree",
    targetId: treeId,
    summary: `Deleted archive “${tree.name}” (${peopleCount} ${peopleCount === 1 ? "person" : "people"}, ${mediaCount} media)`,
    metadata: { treeName: tree.name, peopleCount, mediaCount },
  });

  for (const storageDriver of drivers) {
    await enqueueTreeCleanup({ treeId, storageDriver });
  }
  redirect("/trees");
}

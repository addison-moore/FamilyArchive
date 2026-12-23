"use server";

import { requireMemberRole, requireTreeRole } from "@familyarchive/auth";
import { getDb, people, relationships, userTreePreferences } from "@familyarchive/db";
import {
  isParentRelationshipType,
  isPartnerRelationshipType,
  isRelationshipType,
} from "@familyarchive/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { recordAudit } from "@/lib/audit";
import { getPerson } from "@/lib/people";
import { saveViewScope } from "@/lib/preferences";
import { isTreeViewMode } from "@/lib/tree-graph";

function treePath(treeId: string, extra?: Record<string, string>): string {
  const params = new URLSearchParams(extra);
  const query = params.toString();
  return `/trees/${treeId}${query ? `?${query}` : ""}`;
}

const SCOPE_RETURN_PAGES = new Set(["people", "media", "search"]);
const SCOPE_PRESERVED_PARAMS = new Set([
  "q",
  "selected",
  "size",
  "type",
  "tag",
  "person",
  "place",
  "from",
  "to",
  "mine",
  "collection",
  "uploader",
  "year",
]);

/** Persist the signed-in member's My branch / Everyone preference for this archive. */
export async function setViewScopeAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const scopeRaw = String(formData.get("scope") ?? "");
  const scope = scopeRaw === "all" ? "all" : "branch";
  const { user, isMember } = await requireTreeRole(treeId, "viewer");

  const basePathRaw = String(formData.get("basePath") ?? "");
  const section = basePathRaw.startsWith(`/trees/${treeId}/`)
    ? basePathRaw.slice(`/trees/${treeId}/`.length)
    : "";
  const targetPath = SCOPE_RETURN_PAGES.has(section)
    ? `/trees/${treeId}/${section}`
    : `/trees/${treeId}/people`;

  const params = new URLSearchParams();
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("p:")) continue;
    const paramName = key.slice(2);
    const paramValue = String(value).trim();
    if (SCOPE_PRESERVED_PARAMS.has(paramName) && paramValue) {
      params.set(paramName, paramValue);
    }
  }

  if (user && isMember) {
    await saveViewScope(user.id, treeId, scope);
    revalidatePath(`/trees/${treeId}`, "layout");
  } else {
    params.set("scope", scope);
  }

  const query = params.toString();
  redirect(`${targetPath}${query ? `?${query}` : ""}`);
}

/** Personal preference — any member can set their own starting person. */
export async function setStartingPersonAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const personId = String(formData.get("personId") ?? "");
  const mode = String(formData.get("mode") ?? "both");
  const { user } = await requireMemberRole(treeId, "viewer");
  if (!(await getPerson(treeId, personId))) redirect(treePath(treeId));

  await getDb()
    .insert(userTreePreferences)
    .values({ userId: user.id, treeId, startingPersonId: personId })
    .onConflictDoUpdate({
      target: [userTreePreferences.userId, userTreePreferences.treeId],
      set: { startingPersonId: personId, updatedAt: new Date() },
    });
  redirect(
    treePath(treeId, {
      selected: personId,
      ...(isTreeViewMode(mode) && mode !== "both" ? { mode } : {}),
    }),
  );
}

const quickAddSchema = z.object({
  fullName: z.string().trim().min(1, "Name is required").max(300),
  birthYear: z.coerce.number().int().min(1).max(9999).optional(),
});

/**
 * Canvas quick-add: create a new person AND the relationship to the
 * anchor person in one step. Linking existing people lives on the profile page.
 */
export async function quickAddRelativeAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const anchorId = String(formData.get("personId") ?? "");
  const direction = String(formData.get("direction") ?? "");
  const type = String(formData.get("type") ?? "");
  const mode = String(formData.get("mode") ?? "both");
  const { user } = await requireMemberRole(treeId, "editor");

  const backParams: Record<string, string> = {
    selected: anchorId,
    ...(isTreeViewMode(mode) && mode !== "both" ? { mode } : {}),
  };
  const fail = (message: string) => redirect(treePath(treeId, { ...backParams, error: message }));

  const parsed = quickAddSchema.safeParse({
    fullName: formData.get("fullName"),
    birthYear: String(formData.get("birthYear") ?? "").trim() || undefined,
  });
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid input");
  if (!isRelationshipType(type)) return fail("Invalid relationship type");
  const typeMatchesDirection =
    direction === "partner"
      ? isPartnerRelationshipType(type)
      : (direction === "parent" || direction === "child") && isParentRelationshipType(type);
  if (!typeMatchesDirection) return fail("Relationship type does not match");
  const anchor = await getPerson(treeId, anchorId);
  if (!anchor) return fail("Person not found");

  const newPersonId = await getDb().transaction(async (tx) => {
    const rows = await tx
      .insert(people)
      .values({
        treeId,
        fullName: parsed.data.fullName,
        birthYear: parsed.data.birthYear ?? null,
        createdBy: user.id,
      })
      .returning({ id: people.id });
    const created = rows[0];
    if (!created) throw new Error("Failed to create person");
    const [fromPersonId, toPersonId] =
      direction === "parent" ? [created.id, anchorId] : [anchorId, created.id];
    await tx.insert(relationships).values({ treeId, fromPersonId, toPersonId, type });
    return created.id;
  });
  await recordAudit({
    treeId,
    actorId: user.id,
    action: "person.created",
    targetType: "person",
    targetId: newPersonId,
    summary: `Created person ${parsed.data.fullName}, linked to ${anchor.fullName} (${type.replace(/_/g, " ")})`,
  });

  redirect(
    treePath(treeId, {
      selected: newPersonId,
      ...(isTreeViewMode(mode) && mode !== "both" ? { mode } : {}),
    }),
  );
}

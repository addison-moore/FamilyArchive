"use server";

import { requireMemberRole, requireTreeRole } from "@familyarchive/auth";
import { getDb, people, personNames, relationships } from "@familyarchive/db";
import {
  isGender,
  isParentRelationshipType,
  isPartnerRelationshipType,
  isPersonNameKind,
  isRelationshipType,
  parsePageSize,
  validateDateParts,
  type DateParts,
} from "@familyarchive/shared";
import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { recordAudit } from "@/lib/audit";
import { findSimilarPeople } from "@/lib/duplicates";
import { getPerson, resolvePlaceId } from "@/lib/people";
import { savePeoplePageSize } from "@/lib/preferences";
import { createsParentCycle } from "@/lib/tree-graph";

function peoplePath(treeId: string): string {
  return `/trees/${treeId}/people`;
}

function datePartsFromForm(formData: FormData, prefix: "birth" | "death"): DateParts {
  const part = (name: string): number | null => {
    const raw = String(formData.get(`${prefix}${name}`) ?? "").trim();
    if (!raw) return null;
    const value = Number(raw);
    return Number.isInteger(value) ? value : NaN;
  };
  return {
    year: part("Year"),
    month: part("Month"),
    day: part("Day"),
    approx: formData.get(`${prefix}Approx`) === "on",
  };
}

const personFieldsSchema = z.object({
  fullName: z.string().trim().min(1, "Name is required").max(300),
  gender: z.string().refine(isGender, "Invalid gender"),
  genderCustom: z.string().trim().max(100).optional(),
  biography: z.string().trim().max(20_000).optional(),
  notes: z.string().trim().max(20_000).optional(),
  birthPlace: z.string().trim().max(300).optional(),
  deathPlace: z.string().trim().max(300).optional(),
});

interface ParsedPersonForm {
  fields: z.infer<typeof personFieldsSchema>;
  birth: DateParts;
  death: DateParts;
  /** Checkbox, so absent means false — same handling as the date `approx` flags. */
  verified: boolean;
}

function parsePersonForm(formData: FormData): ParsedPersonForm | string {
  const parsed = personFieldsSchema.safeParse({
    fullName: formData.get("fullName"),
    gender: formData.get("gender"),
    genderCustom: String(formData.get("genderCustom") ?? "").trim() || undefined,
    biography: String(formData.get("biography") ?? "").trim() || undefined,
    notes: String(formData.get("notes") ?? "").trim() || undefined,
    birthPlace: String(formData.get("birthPlace") ?? "").trim() || undefined,
    deathPlace: String(formData.get("deathPlace") ?? "").trim() || undefined,
  });
  if (!parsed.success) return parsed.error.issues[0]?.message ?? "Invalid input";

  const birth = datePartsFromForm(formData, "birth");
  const death = datePartsFromForm(formData, "death");
  for (const parts of [birth, death]) {
    if ([parts.year, parts.month, parts.day].some((v) => Number.isNaN(v))) {
      return "Dates must be whole numbers";
    }
    const dateError = validateDateParts(parts);
    if (dateError) return dateError;
  }
  return { fields: parsed.data, birth, death, verified: formData.get("verified") === "on" };
}

function personValues(form: ParsedPersonForm) {
  return {
    fullName: form.fields.fullName,
    gender: form.fields.gender,
    genderCustom: form.fields.gender === "custom" ? (form.fields.genderCustom ?? null) : null,
    biography: form.fields.biography ?? null,
    notes: form.fields.notes ?? null,
    birthYear: form.birth.year,
    birthMonth: form.birth.month,
    birthDay: form.birth.day,
    birthApprox: form.birth.approx,
    deathYear: form.death.year,
    deathMonth: form.death.month,
    deathDay: form.death.day,
    deathApprox: form.death.approx,
    verified: form.verified,
  };
}

/**
 * Personal preference — any viewer can set their own rows-per-page, and it is
 * remembered for future sessions. Anonymous visitors on a public archive have
 * no account to store it against, so their choice rides in the URL instead.
 * Always returns to the first page: the old page number rarely survives a
 * resize meaningfully.
 */
export async function setPeoplePageSizeAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const { user } = await requireTreeRole(treeId, "viewer");
  const size = parsePageSize(formData.get("size"));

  const params = new URLSearchParams();
  const query = String(formData.get("q") ?? "").trim();
  if (query) params.set("q", query);
  const scope = String(formData.get("scope") ?? "");
  if (scope === "all" || scope === "branch") params.set("scope", scope);
  const selected = String(formData.get("selected") ?? "");
  if (selected) params.set("selected", selected);

  if (size) {
    if (user) {
      await savePeoplePageSize(user.id, treeId, size);
      // The redirect target is often the URL we came from, so the list has to
      // be rebuilt explicitly for the new size to show.
      revalidatePath(peoplePath(treeId));
    } else {
      params.set("size", String(size));
    }
  }

  const search = params.toString();
  redirect(search ? `${peoplePath(treeId)}?${search}` : peoplePath(treeId));
}

export async function createPersonAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const { user } = await requireMemberRole(treeId, "editor");

  const form = parsePersonForm(formData);
  if (typeof form === "string") {
    redirect(`${peoplePath(treeId)}/new?error=${encodeURIComponent(form)}`);
  }

  // One after the other: run together, a new place used for both birth and death
  // missed the lookup twice and was created twice.
  const birthPlaceId = await resolvePlaceId(treeId, form.fields.birthPlace ?? null);
  const deathPlaceId = await resolvePlaceId(treeId, form.fields.deathPlace ?? null);

  const rows = await getDb()
    .insert(people)
    .values({
      treeId,
      ...personValues(form),
      birthPlaceId,
      deathPlaceId,
      createdBy: user.id,
    })
    .returning({ id: people.id });
  const newId = rows[0]?.id;
  if (newId) {
    await recordAudit({
      treeId,
      actorId: user.id,
      action: "person.created",
      targetType: "person",
      targetId: newId,
      summary: `Created person ${form.fields.fullName}`,
    });
  }

  // Non-blocking duplicate warning: the person is created either way.
  const similar = newId
    ? await findSimilarPeople(treeId, form.fields.fullName, form.birth.year, newId)
    : [];
  const suffix = similar.length > 0 ? `?dupWarning=${similar.map((p) => p.id).join(",")}` : "";
  redirect(`${peoplePath(treeId)}/${newId}${suffix}`);
}

export async function updatePersonAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const personId = String(formData.get("personId") ?? "");
  const { user } = await requireMemberRole(treeId, "editor");
  if (!(await getPerson(treeId, personId))) redirect(peoplePath(treeId));

  const form = parsePersonForm(formData);
  if (typeof form === "string") {
    redirect(`${peoplePath(treeId)}/${personId}/edit?error=${encodeURIComponent(form)}`);
  }

  const birthPlaceId = await resolvePlaceId(treeId, form.fields.birthPlace ?? null);
  const deathPlaceId = await resolvePlaceId(treeId, form.fields.deathPlace ?? null);

  await getDb()
    .update(people)
    .set({ ...personValues(form), birthPlaceId, deathPlaceId, updatedAt: new Date() })
    .where(and(eq(people.id, personId), eq(people.treeId, treeId), isNull(people.deletedAt)));
  await recordAudit({
    treeId,
    actorId: user.id,
    action: "person.updated",
    targetType: "person",
    targetId: personId,
    summary: `Edited person ${form.fields.fullName}`,
  });
  redirect(`${peoplePath(treeId)}/${personId}`);
}

/** Moves the person to Trash: the row is kept, flagged, and filtered out. */
export async function deletePersonAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const personId = String(formData.get("personId") ?? "");
  const { user } = await requireMemberRole(treeId, "editor");

  const deleted = await getDb()
    .update(people)
    .set({ deletedAt: new Date(), deletedBy: user.id })
    .where(and(eq(people.id, personId), eq(people.treeId, treeId), isNull(people.deletedAt)))
    .returning({ fullName: people.fullName });
  if (deleted[0]) {
    await recordAudit({
      treeId,
      actorId: user.id,
      action: "person.deleted",
      targetType: "person",
      targetId: personId,
      summary: `Moved person ${deleted[0].fullName} to Trash`,
    });
    redirect(`${peoplePath(treeId)}?trashed=${personId}`);
  }
  redirect(peoplePath(treeId));
}

export async function addPersonNameAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const personId = String(formData.get("personId") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const kindRaw = String(formData.get("kind") ?? "");
  await requireMemberRole(treeId, "editor");
  if (!name || name.length > 300 || !(await getPerson(treeId, personId))) return;

  await getDb()
    .insert(personNames)
    .values({ personId, name, kind: isPersonNameKind(kindRaw) ? kindRaw : null });
  revalidatePath(`${peoplePath(treeId)}/${personId}/edit`);
}

export async function removePersonNameAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const personId = String(formData.get("personId") ?? "");
  const nameId = String(formData.get("nameId") ?? "");
  await requireMemberRole(treeId, "editor");
  if (!(await getPerson(treeId, personId))) return;

  await getDb()
    .delete(personNames)
    .where(and(eq(personNames.id, nameId), eq(personNames.personId, personId)));
  revalidatePath(`${peoplePath(treeId)}/${personId}/edit`);
}

/**
 * Add a relationship from a person's profile. `direction` gives the anchor
 * person's perspective; parent edges are stored parent→child.
 */
export async function addRelationshipAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const personId = String(formData.get("personId") ?? "");
  const otherPersonId = String(formData.get("otherPersonId") ?? "");
  const direction = String(formData.get("direction") ?? "");
  const type = String(formData.get("type") ?? "");
  const notes =
    String(formData.get("notes") ?? "")
      .trim()
      .slice(0, 2000) || null;
  const { user } = await requireMemberRole(treeId, "editor");

  const profilePath = `${peoplePath(treeId)}/${personId}`;
  const fail = (message: string): never =>
    redirect(`${profilePath}?error=${encodeURIComponent(message)}`);

  if (!isRelationshipType(type)) return fail("Invalid relationship type");
  if (personId === otherPersonId) return fail("A person cannot be related to themselves");
  const typeMatchesDirection =
    direction === "partner"
      ? isPartnerRelationshipType(type)
      : (direction === "parent" || direction === "child") && isParentRelationshipType(type);
  if (!typeMatchesDirection) return fail("Relationship type does not match");

  const [anchor, other] = await Promise.all([
    getPerson(treeId, personId),
    getPerson(treeId, otherPersonId),
  ]);
  if (!anchor || !other) return fail("Person not found in this archive");

  const [fromPersonId, toPersonId] =
    direction === "parent" ? [otherPersonId, personId] : [personId, otherPersonId];

  // Prevent making someone their own ancestor (direct reversal or multi-hop loop).
  if (
    isParentRelationshipType(type) &&
    (await createsParentCycle(treeId, fromPersonId, toPersonId))
  ) {
    return fail(
      "That would create a loop in the family tree — a person can't be their own ancestor.",
    );
  }

  // Partner edges are symmetric — reject the mirrored duplicate too.
  if (isPartnerRelationshipType(type)) {
    const mirrored = await getDb()
      .select({ id: relationships.id })
      .from(relationships)
      .where(
        and(
          eq(relationships.treeId, treeId),
          eq(relationships.fromPersonId, toPersonId),
          eq(relationships.toPersonId, fromPersonId),
          eq(relationships.type, type),
        ),
      )
      .limit(1);
    if (mirrored.length > 0) return fail("That relationship already exists");
  }

  const added = await getDb()
    .insert(relationships)
    .values({ treeId, fromPersonId, toPersonId, type, notes })
    .onConflictDoNothing()
    .returning({ id: relationships.id });
  if (added[0]) {
    await recordAudit({
      treeId,
      actorId: user.id,
      action: "relationship.created",
      targetType: "relationship",
      targetId: added[0].id,
      summary: `Linked ${anchor.fullName} and ${other.fullName} (${type.replace(/_/g, " ")})`,
    });
  }
  redirect(profilePath);
}

export async function removeRelationshipAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const personId = String(formData.get("personId") ?? "");
  const relationshipId = String(formData.get("relationshipId") ?? "");
  const { user } = await requireMemberRole(treeId, "editor");

  const removed = await getDb()
    .delete(relationships)
    .where(and(eq(relationships.id, relationshipId), eq(relationships.treeId, treeId)))
    .returning({ type: relationships.type });
  if (removed[0]) {
    await recordAudit({
      treeId,
      actorId: user.id,
      action: "relationship.deleted",
      targetType: "relationship",
      targetId: relationshipId,
      summary: `Removed a ${removed[0].type.replace(/_/g, " ")} relationship`,
    });
  }
  revalidatePath(`${peoplePath(treeId)}/${personId}`);
}

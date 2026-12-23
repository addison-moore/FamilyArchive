import { auditLogs, getDb, isUniqueViolation, mediaItems, people, places } from "@familyarchive/db";
import { and, asc, count, desc, eq, ilike, isNull, ne, or, sql } from "drizzle-orm";

import { recordAudit } from "@/lib/audit";
import type { MediaRow } from "@/lib/media";
import { likePattern, type PersonRow } from "@/lib/people";

/** A place operation refused for a reason the user can act on. */
export class PlaceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlaceError";
  }
}

export type PlaceRow = typeof places.$inferSelect;

export interface PlaceSummary {
  id: string;
  displayName: string;
  notes: string | null;
  rawImported: string | null;
  peopleCount: number;
  mediaCount: number;
}

export interface PlacePersonEntry {
  person: PersonRow;
  bornHere: boolean;
  diedHere: boolean;
}

export interface PlaceDetail {
  place: PlaceRow;
  people: PlacePersonEntry[];
  media: MediaRow[];
  totalMedia: number;
}

export function normalizePlaceName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

export function placesUrl(treeId: string, params: Record<string, string | undefined> = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const query = search.toString();
  return `/trees/${treeId}/places${query ? `?${query}` : ""}`;
}

export function placeUrl(
  treeId: string,
  placeId: string,
  params: Record<string, string | undefined> = {},
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const query = search.toString();
  return `/trees/${treeId}/places/${placeId}${query ? `?${query}` : ""}`;
}

function placeWhere(treeId: string, query?: string) {
  const q = query?.trim();
  if (!q) return eq(places.treeId, treeId);
  return and(eq(places.treeId, treeId), ilike(places.displayName, likePattern(q)));
}

export async function countPlaces(treeId: string, query?: string): Promise<number> {
  const [row] = await getDb()
    .select({ total: count() })
    .from(places)
    .where(placeWhere(treeId, query));
  return Number(row?.total ?? 0);
}

export async function listPlacesPage(
  treeId: string,
  query: string | undefined,
  page: { limit: number; offset: number },
): Promise<PlaceSummary[]> {
  const rows = await getDb()
    .select({
      id: places.id,
      displayName: places.displayName,
      notes: places.notes,
      rawImported: places.rawImported,
      // Qualify outer "places" columns explicitly: Drizzle omits table prefixes in
      // single-table queries, so an interpolated `${places.id}` would resolve to
      // the inner subquery's `p.id` / `m.id` instead.
      peopleCount: sql<number>`(
        select count(*)::int from people p
        where p.tree_id = "places"."tree_id"
          and p.deleted_at is null
          and (p.birth_place_id = "places"."id" or p.death_place_id = "places"."id")
      )`,
      mediaCount: sql<number>`(
        select count(*)::int from media_items m
        where m.tree_id = "places"."tree_id"
          and m.deleted_at is null
          and m.place_id = "places"."id"
      )`,
    })
    .from(places)
    .where(placeWhere(treeId, query))
    .orderBy(sql`lower(${places.displayName}) asc`, asc(places.id))
    .limit(page.limit)
    .offset(page.offset);
  return rows;
}

export async function listAllPlaces(
  treeId: string,
  excludeId?: string,
): Promise<{ id: string; displayName: string }[]> {
  return getDb()
    .select({ id: places.id, displayName: places.displayName })
    .from(places)
    .where(
      excludeId
        ? and(eq(places.treeId, treeId), ne(places.id, excludeId))
        : eq(places.treeId, treeId),
    )
    .orderBy(sql`lower(${places.displayName}) asc`, asc(places.id));
}

export async function getPlace(treeId: string, placeId: string): Promise<PlaceRow | null> {
  const rows = await getDb()
    .select()
    .from(places)
    .where(and(eq(places.id, placeId), eq(places.treeId, treeId)))
    .limit(1);
  return rows[0] ?? null;
}

const PLACE_MEDIA_PREVIEW_LIMIT = 24;

export async function getPlaceDetail(treeId: string, placeId: string): Promise<PlaceDetail | null> {
  const place = await getPlace(treeId, placeId);
  if (!place) return null;

  const db = getDb();
  const [linkedPeople, linkedMedia, [mediaCountRow]] = await Promise.all([
    db
      .select()
      .from(people)
      .where(
        and(
          eq(people.treeId, treeId),
          isNull(people.deletedAt),
          or(eq(people.birthPlaceId, placeId), eq(people.deathPlaceId, placeId)),
        ),
      )
      .orderBy(asc(people.fullName), asc(people.id)),
    db
      .select()
      .from(mediaItems)
      .where(
        and(
          eq(mediaItems.treeId, treeId),
          isNull(mediaItems.deletedAt),
          eq(mediaItems.placeId, placeId),
        ),
      )
      .orderBy(desc(mediaItems.createdAt), desc(mediaItems.id))
      .limit(PLACE_MEDIA_PREVIEW_LIMIT),
    db
      .select({ total: count() })
      .from(mediaItems)
      .where(
        and(
          eq(mediaItems.treeId, treeId),
          isNull(mediaItems.deletedAt),
          eq(mediaItems.placeId, placeId),
        ),
      ),
  ]);

  return {
    place,
    people: linkedPeople.map((person) => ({
      person,
      bornHere: person.birthPlaceId === placeId,
      diedHere: person.deathPlaceId === placeId,
    })),
    media: linkedMedia,
    totalMedia: Number(mediaCountRow?.total ?? 0),
  };
}

/** Rename a place or update its notes (editor+). Rejects case-insensitive collisions. */
export async function renamePlace(
  treeId: string,
  placeId: string,
  rawName: string,
  rawNotes: string | null,
  actorId: string,
): Promise<void> {
  const displayName = normalizePlaceName(rawName);
  if (!displayName) throw new PlaceError("Place name is required.");
  if (displayName.length > 300) throw new PlaceError("Place name must be 300 characters or fewer.");
  const notes = rawNotes?.trim().slice(0, 5000) || null;

  const existing = await getPlace(treeId, placeId);
  if (!existing) throw new PlaceError("That place no longer exists.");

  const db = getDb();
  const conflict = await db
    .select({ id: places.id, displayName: places.displayName })
    .from(places)
    .where(
      and(
        eq(places.treeId, treeId),
        ne(places.id, placeId),
        sql`lower(${places.displayName}) = lower(${displayName})`,
      ),
    )
    .limit(1);
  if (conflict[0]) {
    throw new PlaceError(
      `A place named “${conflict[0].displayName}” already exists. Use Merge below to combine them.`,
    );
  }

  try {
    await db
      .update(places)
      .set({ displayName, notes, updatedAt: new Date() })
      .where(and(eq(places.id, placeId), eq(places.treeId, treeId)));
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new PlaceError(
        "Another place with that name already exists. Use Merge below to combine them.",
      );
    }
    throw error;
  }

  await recordAudit({
    treeId,
    actorId,
    action: "place.updated",
    targetType: "place",
    targetId: placeId,
    summary:
      existing.displayName === displayName
        ? `Updated notes for place ${displayName}`
        : `Renamed place ${existing.displayName} to ${displayName}`,
    metadata: { from: existing.displayName, to: displayName },
  });
}

/**
 * Merge `sourcePlaceId` into `targetPlaceId`: re-point every person birth/death
 * place and media place (including items in Trash so restoring keeps them) and
 * remove the source place in one transaction.
 */
export async function mergePlace(
  treeId: string,
  sourcePlaceId: string,
  targetPlaceId: string,
  actorId: string,
): Promise<void> {
  if (!targetPlaceId || sourcePlaceId === targetPlaceId) {
    throw new PlaceError("Choose a different place to merge into.");
  }

  await getDb().transaction(async (tx) => {
    const [source, target] = await Promise.all([
      tx
        .select({ id: places.id, displayName: places.displayName })
        .from(places)
        .where(and(eq(places.id, sourcePlaceId), eq(places.treeId, treeId)))
        .limit(1),
      tx
        .select({ id: places.id, displayName: places.displayName })
        .from(places)
        .where(and(eq(places.id, targetPlaceId), eq(places.treeId, treeId)))
        .limit(1),
    ]);
    if (!source[0]) throw new PlaceError("That place no longer exists.");
    if (!target[0]) throw new PlaceError("The destination place no longer exists.");

    const now = new Date();
    await tx
      .update(people)
      .set({ birthPlaceId: targetPlaceId, updatedAt: now })
      .where(and(eq(people.treeId, treeId), eq(people.birthPlaceId, sourcePlaceId)));
    await tx
      .update(people)
      .set({ deathPlaceId: targetPlaceId, updatedAt: now })
      .where(and(eq(people.treeId, treeId), eq(people.deathPlaceId, sourcePlaceId)));
    await tx
      .update(mediaItems)
      .set({ placeId: targetPlaceId, updatedAt: now })
      .where(and(eq(mediaItems.treeId, treeId), eq(mediaItems.placeId, sourcePlaceId)));

    await tx.delete(places).where(and(eq(places.id, sourcePlaceId), eq(places.treeId, treeId)));

    await tx.insert(auditLogs).values({
      treeId,
      actorId,
      action: "place.merged",
      targetType: "place",
      targetId: targetPlaceId,
      summary: `Merged place ${source[0].displayName} into ${target[0].displayName}`,
      metadata: {
        sourcePlaceId,
        sourceName: source[0].displayName,
        targetPlaceId,
        targetName: target[0].displayName,
      },
    });
  });
}

/** Delete a place only when no live people or media reference it. */
export async function deleteUnusedPlace(
  treeId: string,
  placeId: string,
  actorId: string,
): Promise<void> {
  await getDb().transaction(async (tx) => {
    const [place] = await tx
      .select({ id: places.id, displayName: places.displayName })
      .from(places)
      .where(and(eq(places.id, placeId), eq(places.treeId, treeId)))
      .limit(1);
    if (!place) throw new PlaceError("That place no longer exists.");

    const [[peopleRow], [mediaRow]] = await Promise.all([
      tx
        .select({ total: count() })
        .from(people)
        .where(
          and(
            eq(people.treeId, treeId),
            isNull(people.deletedAt),
            or(eq(people.birthPlaceId, placeId), eq(people.deathPlaceId, placeId)),
          ),
        ),
      tx
        .select({ total: count() })
        .from(mediaItems)
        .where(
          and(
            eq(mediaItems.treeId, treeId),
            isNull(mediaItems.deletedAt),
            eq(mediaItems.placeId, placeId),
          ),
        ),
    ]);
    if (Number(peopleRow?.total ?? 0) > 0 || Number(mediaRow?.total ?? 0) > 0) {
      throw new PlaceError(
        "This place is still linked to people or media. Merge it into another place or remove those links first.",
      );
    }

    await tx.delete(places).where(and(eq(places.id, placeId), eq(places.treeId, treeId)));
    await tx.insert(auditLogs).values({
      treeId,
      actorId,
      action: "place.deleted",
      targetType: "place",
      targetId: placeId,
      summary: `Deleted unused place ${place.displayName}`,
      metadata: { displayName: place.displayName },
    });
  });
}

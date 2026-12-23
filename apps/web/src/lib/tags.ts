import {
  auditLogs,
  getDb,
  isUniqueViolation,
  mediaItems,
  mediaTags,
  tags,
} from "@familyarchive/db";
import { and, asc, count, eq, ilike, isNull, ne, sql } from "drizzle-orm";

import { recordAudit } from "@/lib/audit";
import { likePattern } from "@/lib/people";

/** A tag operation refused for a reason the editor can act on. */
export class TagError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TagError";
  }
}

export const MAX_TAG_NAME_LENGTH = 100;

export interface TagSummary {
  id: string;
  name: string;
  mediaCount: number;
}

export function normalizeTagName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

export function tagsUrl(treeId: string, params: Record<string, string | undefined> = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const query = search.toString();
  return `/trees/${treeId}/tags${query ? `?${query}` : ""}`;
}

function tagWhere(treeId: string, query?: string) {
  const q = query?.trim();
  if (!q) return eq(tags.treeId, treeId);
  return and(eq(tags.treeId, treeId), ilike(tags.name, likePattern(q)));
}

export async function countTags(treeId: string, query?: string): Promise<number> {
  const [row] = await getDb().select({ total: count() }).from(tags).where(tagWhere(treeId, query));
  return Number(row?.total ?? 0);
}

export async function listTagsPage(
  treeId: string,
  query: string | undefined,
  page: { limit: number; offset: number },
): Promise<TagSummary[]> {
  return getDb()
    .select({
      id: tags.id,
      name: tags.name,
      // Explicitly qualify outer "tags" columns: Drizzle omits table prefixes in
      // single-table queries, so an interpolated `${tags.id}` would resolve to
      // the joined table's `m.id` instead.
      mediaCount: sql<number>`(
        select count(*)::int from media_tags mt
        join media_items m on m.id = mt.media_id
        where mt.tag_id = "tags"."id"
          and m.tree_id = "tags"."tree_id"
          and m.deleted_at is null
      )`,
    })
    .from(tags)
    .where(tagWhere(treeId, query))
    .orderBy(asc(tags.name), asc(tags.id))
    .limit(page.limit)
    .offset(page.offset);
}

export async function listAllTags(treeId: string): Promise<{ id: string; name: string }[]> {
  return getDb()
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(eq(tags.treeId, treeId))
    .orderBy(asc(tags.name), asc(tags.id));
}

/** Rename a tag (editor+). Rejects collisions with existing tags in this archive. */
export async function renameTag(
  treeId: string,
  tagId: string,
  rawName: string,
  actorId: string,
): Promise<void> {
  const name = normalizeTagName(rawName);
  if (!name) throw new TagError("Tag name is required.");
  if (name.length > MAX_TAG_NAME_LENGTH) {
    throw new TagError(`Tag name must be ${MAX_TAG_NAME_LENGTH} characters or fewer.`);
  }

  const db = getDb();
  const [existing] = await db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(and(eq(tags.id, tagId), eq(tags.treeId, treeId)))
    .limit(1);
  if (!existing) throw new TagError("That tag no longer exists.");
  if (existing.name === name) return;

  const conflict = await db
    .select({ id: tags.id, name: tags.name })
    .from(tags)
    .where(and(eq(tags.treeId, treeId), ne(tags.id, tagId), eq(tags.name, name)))
    .limit(1);
  if (conflict[0]) {
    throw new TagError(
      `A tag named “${conflict[0].name}” already exists. Use Merge to combine them.`,
    );
  }

  try {
    await db
      .update(tags)
      .set({ name })
      .where(and(eq(tags.id, tagId), eq(tags.treeId, treeId)));
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new TagError("Another tag with that name already exists. Use Merge to combine them.");
    }
    throw error;
  }

  await recordAudit({
    treeId,
    actorId,
    action: "tag.updated",
    targetType: "tag",
    targetId: tagId,
    summary: `Renamed tag “${existing.name}” to “${name}”`,
    metadata: { from: existing.name, to: name },
  });
}

/**
 * Merge `sourceTagId` into `targetTagId`: move all media associations (including
 * items currently in Trash so restoring preserves the tag) without duplicate
 * key errors, then remove the source tag in one transaction.
 */
export async function mergeTag(
  treeId: string,
  sourceTagId: string,
  targetTagId: string,
  actorId: string,
): Promise<void> {
  if (!targetTagId || sourceTagId === targetTagId) {
    throw new TagError("Choose a different tag to merge into.");
  }

  await getDb().transaction(async (tx) => {
    const [source, target] = await Promise.all([
      tx
        .select({ id: tags.id, name: tags.name })
        .from(tags)
        .where(and(eq(tags.id, sourceTagId), eq(tags.treeId, treeId)))
        .limit(1),
      tx
        .select({ id: tags.id, name: tags.name })
        .from(tags)
        .where(and(eq(tags.id, targetTagId), eq(tags.treeId, treeId)))
        .limit(1),
    ]);
    if (!source[0]) throw new TagError("That tag no longer exists.");
    if (!target[0]) throw new TagError("The destination tag no longer exists.");

    await tx.execute(sql`
      insert into media_tags (media_id, tag_id, created_at)
      select media_id, ${targetTagId}, created_at
      from media_tags
      where tag_id = ${sourceTagId}
      on conflict (media_id, tag_id) do nothing
    `);
    await tx.delete(tags).where(and(eq(tags.id, sourceTagId), eq(tags.treeId, treeId)));

    await tx.insert(auditLogs).values({
      treeId,
      actorId,
      action: "tag.merged",
      targetType: "tag",
      targetId: targetTagId,
      summary: `Merged tag “${source[0].name}” into “${target[0].name}”`,
      metadata: {
        sourceTagId,
        sourceName: source[0].name,
        targetTagId,
        targetName: target[0].name,
      },
    });
  });
}

/** Delete a tag from the archive, removing it from any tagged media (editor+). */
export async function deleteTag(treeId: string, tagId: string, actorId: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    const [tag] = await tx
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(and(eq(tags.id, tagId), eq(tags.treeId, treeId)))
      .limit(1);
    if (!tag) throw new TagError("That tag no longer exists.");

    const [mediaCountRow] = await tx
      .select({ total: count() })
      .from(mediaTags)
      .innerJoin(mediaItems, eq(mediaTags.mediaId, mediaItems.id))
      .where(
        and(
          eq(mediaTags.tagId, tagId),
          eq(mediaItems.treeId, treeId),
          isNull(mediaItems.deletedAt),
        ),
      );
    const mediaCount = Number(mediaCountRow?.total ?? 0);

    await tx.delete(tags).where(and(eq(tags.id, tagId), eq(tags.treeId, treeId)));
    await tx.insert(auditLogs).values({
      treeId,
      actorId,
      action: "tag.deleted",
      targetType: "tag",
      targetId: tagId,
      summary: `Deleted tag “${tag.name}”`,
      metadata: { name: tag.name, mediaCount },
    });
  });
}

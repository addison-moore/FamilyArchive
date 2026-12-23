"use server";

import { requireMemberRole, requireTreeRole } from "@familyarchive/auth";
import { collectionMedia, getDb, mediaItems, mediaTags, tags } from "@familyarchive/db";
import { parsePageSize } from "@familyarchive/shared";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { recordAudit } from "@/lib/audit";
import { getCollection } from "@/lib/collections";
import { MAX_TAG_NAME_LENGTH, normalizeTagName } from "@/lib/tags";

const MEDIA_FILTER_KEYS = [
  "type",
  "tag",
  "person",
  "place",
  "from",
  "to",
  "mine",
  "scope",
  "collection",
  "page",
  "size",
] as const;

const MAX_BULK_MEDIA_IDS = 200;

function parseSelectedMediaIds(formData: FormData): string[] {
  const seen = new Set<string>();
  for (const raw of formData.getAll("mediaId")) {
    const id = String(raw).trim();
    if (id) seen.add(id);
    if (seen.size >= MAX_BULK_MEDIA_IDS) break;
  }
  return [...seen];
}

function mediaReturnUrl(
  treeId: string,
  returnQuery: string,
  extra: Record<string, string> = {},
): string {
  const incoming = new URLSearchParams(returnQuery);
  const params = new URLSearchParams();
  for (const key of MEDIA_FILTER_KEYS) {
    const value = incoming.get(key)?.trim();
    if (value) params.set(key, value);
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value) params.set(key, value);
  }
  const query = params.toString();
  return `/trees/${treeId}/media${query ? `?${query}` : ""}`;
}

/**
 * Rows-per-page for the media grid. Always returns to the first page — the old
 * page number rarely survives a resize meaningfully.
 */
export async function setMediaPageSizeAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  await requireTreeRole(treeId, "viewer");

  const params = new URLSearchParams();
  for (const name of [
    "type",
    "tag",
    "person",
    "place",
    "from",
    "to",
    "mine",
    "scope",
    "collection",
  ]) {
    const value = String(formData.get(name) ?? "").trim();
    if (value) params.set(name, value);
  }
  const size = parsePageSize(formData.get("size"));
  if (size) params.set("size", String(size));

  const query = params.toString();
  redirect(`/trees/${treeId}/media${query ? `?${query}` : ""}`);
}

/** Apply a tag to multiple media items in this archive (contributor+). */
export async function bulkAddMediaTagAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const returnQuery = String(formData.get("returnQuery") ?? "");
  const name = normalizeTagName(String(formData.get("name") ?? "")).slice(0, MAX_TAG_NAME_LENGTH);
  const { user } = await requireMemberRole(treeId, "contributor");

  const ids = parseSelectedMediaIds(formData);
  if (ids.length === 0) {
    redirect(mediaReturnUrl(treeId, returnQuery, { error: "Select at least one media item" }));
  }
  if (!name) {
    redirect(mediaReturnUrl(treeId, returnQuery, { error: "Enter a tag name" }));
  }

  const db = getDb();
  const validRows = await db
    .select({ id: mediaItems.id })
    .from(mediaItems)
    .where(
      and(eq(mediaItems.treeId, treeId), isNull(mediaItems.deletedAt), inArray(mediaItems.id, ids)),
    );
  const validIds = validRows.map((row) => row.id);
  if (validIds.length === 0) {
    redirect(mediaReturnUrl(treeId, returnQuery, { error: "No matching media items found" }));
  }

  const existing = await db
    .select({ id: tags.id })
    .from(tags)
    .where(and(eq(tags.treeId, treeId), eq(tags.name, name)))
    .limit(1);
  let tagId = existing[0]?.id;
  if (!tagId) {
    const inserted = await db
      .insert(tags)
      .values({ treeId, name })
      .onConflictDoNothing()
      .returning({ id: tags.id });
    tagId = inserted[0]?.id;
    if (!tagId) {
      const raced = await db
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.treeId, treeId), eq(tags.name, name)))
        .limit(1);
      tagId = raced[0]?.id;
    }
  }
  if (!tagId) {
    redirect(mediaReturnUrl(treeId, returnQuery, { error: "Could not create tag" }));
  }

  await db
    .insert(mediaTags)
    .values(validIds.map((mediaId) => ({ mediaId, tagId })))
    .onConflictDoNothing();

  await recordAudit({
    treeId,
    actorId: user.id,
    action: "media.bulk_tagged",
    targetType: "tree",
    targetId: treeId,
    summary: `Tagged ${validIds.length} media ${validIds.length === 1 ? "item" : "items"} with "${name}"`,
    metadata: { tagId, tagName: name, count: validIds.length, mediaIds: validIds },
  });

  revalidatePath(`/trees/${treeId}/media`);
  redirect(
    mediaReturnUrl(treeId, returnQuery, {
      bulk: "tagged",
      count: String(validIds.length),
      label: name,
    }),
  );
}

/** Add multiple media items to a collection in this archive (contributor+). */
export async function bulkAddMediaToCollectionAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const returnQuery = String(formData.get("returnQuery") ?? "");
  const collectionId = String(formData.get("collectionId") ?? "").trim();
  const { user } = await requireMemberRole(treeId, "contributor");

  const ids = parseSelectedMediaIds(formData);
  if (ids.length === 0) {
    redirect(mediaReturnUrl(treeId, returnQuery, { error: "Select at least one media item" }));
  }
  const collection = collectionId ? await getCollection(treeId, collectionId) : null;
  if (!collection) {
    redirect(mediaReturnUrl(treeId, returnQuery, { error: "Choose a collection" }));
  }

  const db = getDb();
  const validRows = await db
    .select({ id: mediaItems.id })
    .from(mediaItems)
    .where(
      and(eq(mediaItems.treeId, treeId), isNull(mediaItems.deletedAt), inArray(mediaItems.id, ids)),
    );
  const validIds = validRows.map((row) => row.id);
  if (validIds.length === 0) {
    redirect(mediaReturnUrl(treeId, returnQuery, { error: "No matching media items found" }));
  }

  await db
    .insert(collectionMedia)
    .values(validIds.map((mediaId) => ({ collectionId: collection.id, mediaId })))
    .onConflictDoNothing();

  await recordAudit({
    treeId,
    actorId: user.id,
    action: "media.bulk_collected",
    targetType: "collection",
    targetId: collection.id,
    summary: `Added ${validIds.length} media ${validIds.length === 1 ? "item" : "items"} to collection ${collection.name}`,
    metadata: { collectionId: collection.id, count: validIds.length, mediaIds: validIds },
  });

  revalidatePath(`/trees/${treeId}/media`);
  revalidatePath(`/trees/${treeId}/collections/${collection.id}`);
  redirect(
    mediaReturnUrl(treeId, returnQuery, {
      bulk: "collected",
      count: String(validIds.length),
      label: collection.name,
    }),
  );
}

/** Soft-delete multiple media items to Trash (editor+). */
export async function bulkDeleteMediaAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const returnQuery = String(formData.get("returnQuery") ?? "");
  const { user } = await requireMemberRole(treeId, "editor");

  const ids = parseSelectedMediaIds(formData);
  if (ids.length === 0) {
    redirect(mediaReturnUrl(treeId, returnQuery, { error: "Select at least one media item" }));
  }

  const deleted = await getDb()
    .update(mediaItems)
    .set({ deletedAt: new Date(), deletedBy: user.id })
    .where(
      and(eq(mediaItems.treeId, treeId), isNull(mediaItems.deletedAt), inArray(mediaItems.id, ids)),
    )
    .returning({ id: mediaItems.id });

  if (deleted.length === 0) {
    redirect(mediaReturnUrl(treeId, returnQuery, { error: "No matching media items found" }));
  }

  await recordAudit({
    treeId,
    actorId: user.id,
    action: "media.bulk_deleted",
    targetType: "tree",
    targetId: treeId,
    summary: `Moved ${deleted.length} media ${deleted.length === 1 ? "item" : "items"} to Trash`,
    metadata: { count: deleted.length, mediaIds: deleted.map((row) => row.id) },
  });

  revalidatePath(`/trees/${treeId}`, "layout");
  redirect(
    mediaReturnUrl(treeId, returnQuery, {
      bulk: "deleted",
      count: String(deleted.length),
    }),
  );
}

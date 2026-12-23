"use server";

import { requireMemberRole } from "@familyarchive/auth";
import { parsePageSize } from "@familyarchive/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { deleteTag, mergeTag, renameTag, TagError, tagsUrl } from "@/lib/tags";

async function refusal(work: () => Promise<void>): Promise<TagError | null> {
  try {
    await work();
    return null;
  } catch (error) {
    if (error instanceof TagError) return error;
    throw error;
  }
}

function preservedListParams(formData: FormData): Record<string, string | undefined> {
  const q = String(formData.get("q") ?? "").trim() || undefined;
  const size = parsePageSize(formData.get("size"));
  const pageRaw = String(formData.get("page") ?? "").trim();
  const page = /^\d+$/.test(pageRaw) && Number(pageRaw) > 1 ? pageRaw : undefined;
  return { q, size: size ? String(size) : undefined, page };
}

/** Rows per page for the tags list, carried in the URL (editor+). */
export async function setTagsPageSizeAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  await requireMemberRole(treeId, "editor");
  const q = String(formData.get("q") ?? "").trim() || undefined;
  const size = parsePageSize(formData.get("size"));
  redirect(tagsUrl(treeId, { q, size: size ? String(size) : undefined }));
}

/** Rename a tag (editor+). */
export async function renameTagAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const tagId = String(formData.get("tagId") ?? "");
  const name = String(formData.get("name") ?? "");
  const { user } = await requireMemberRole(treeId, "editor");
  const base = preservedListParams(formData);

  const refused = await refusal(() => renameTag(treeId, tagId, name, user.id));
  revalidatePath(`/trees/${treeId}`, "layout");
  if (refused) redirect(tagsUrl(treeId, { ...base, error: refused.message }));
  redirect(tagsUrl(treeId, { ...base, saved: "1" }));
}

/** Merge one tag into another, combining their tagged media (editor+). */
export async function mergeTagAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const sourceTagId = String(formData.get("tagId") ?? "");
  const targetTagId = String(formData.get("targetTagId") ?? "");
  const { user } = await requireMemberRole(treeId, "editor");
  const base = preservedListParams(formData);

  const refused = await refusal(() => mergeTag(treeId, sourceTagId, targetTagId, user.id));
  revalidatePath(`/trees/${treeId}`, "layout");
  if (refused) redirect(tagsUrl(treeId, { ...base, error: refused.message }));
  redirect(tagsUrl(treeId, { ...base, merged: "1" }));
}

/** Delete a tag from the archive (editor+). */
export async function deleteTagAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const tagId = String(formData.get("tagId") ?? "");
  const { user } = await requireMemberRole(treeId, "editor");
  const base = preservedListParams(formData);

  const refused = await refusal(() => deleteTag(treeId, tagId, user.id));
  revalidatePath(`/trees/${treeId}`, "layout");
  if (refused) redirect(tagsUrl(treeId, { ...base, error: refused.message }));
  redirect(tagsUrl(treeId, { ...base, deleted: "1" }));
}

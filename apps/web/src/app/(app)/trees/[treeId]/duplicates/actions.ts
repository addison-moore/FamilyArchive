"use server";

import { requireMemberRole } from "@familyarchive/auth";
import { parsePageSize } from "@familyarchive/shared";
import { redirect } from "next/navigation";

/** Rows per page on the duplicates list, kept in the URL like Trash. */
export async function setDuplicatesPageSizeAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  await requireMemberRole(treeId, "editor");
  const size = parsePageSize(formData.get("size"));
  redirect(size ? `/trees/${treeId}/duplicates?size=${size}` : `/trees/${treeId}/duplicates`);
}

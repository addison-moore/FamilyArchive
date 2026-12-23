"use server";

import { requireMemberRole, requireTreeRole } from "@familyarchive/auth";
import { parsePageSize } from "@familyarchive/shared";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  deleteUnusedPlace,
  mergePlace,
  PlaceError,
  placesUrl,
  placeUrl,
  renamePlace,
} from "@/lib/places";

async function refusal(work: () => Promise<void>): Promise<PlaceError | null> {
  try {
    await work();
    return null;
  } catch (error) {
    if (error instanceof PlaceError) return error;
    throw error;
  }
}

/** Rows per page for the places list, carried in the URL. */
export async function setPlacesPageSizeAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  await requireTreeRole(treeId, "viewer");
  const q = String(formData.get("q") ?? "").trim() || undefined;
  const size = parsePageSize(formData.get("size"));
  redirect(placesUrl(treeId, { q, size: size ? String(size) : undefined }));
}

/** Rename a place or update its notes (editor+). */
export async function renamePlaceAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const placeId = String(formData.get("placeId") ?? "");
  const displayName = String(formData.get("displayName") ?? "");
  const notes = String(formData.get("notes") ?? "");
  const { user } = await requireMemberRole(treeId, "editor");

  const refused = await refusal(() => renamePlace(treeId, placeId, displayName, notes, user.id));
  revalidatePath(`/trees/${treeId}`, "layout");
  if (refused) redirect(placeUrl(treeId, placeId, { error: refused.message }));
  redirect(placeUrl(treeId, placeId, { saved: "1" }));
}

/** Merge one place into another, moving all people and media references (editor+). */
export async function mergePlaceAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const sourcePlaceId = String(formData.get("placeId") ?? "");
  const targetPlaceId = String(formData.get("targetPlaceId") ?? "");
  const { user } = await requireMemberRole(treeId, "editor");

  const refused = await refusal(() => mergePlace(treeId, sourcePlaceId, targetPlaceId, user.id));
  revalidatePath(`/trees/${treeId}`, "layout");
  if (refused) redirect(placeUrl(treeId, sourcePlaceId, { error: refused.message }));
  redirect(placeUrl(treeId, targetPlaceId, { merged: "1" }));
}

/** Delete an unused place (editor+). */
export async function deletePlaceAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  const placeId = String(formData.get("placeId") ?? "");
  const { user } = await requireMemberRole(treeId, "editor");

  const refused = await refusal(() => deleteUnusedPlace(treeId, placeId, user.id));
  revalidatePath(`/trees/${treeId}`, "layout");
  if (refused) redirect(placeUrl(treeId, placeId, { error: refused.message }));
  redirect(placesUrl(treeId, { deleted: "1" }));
}

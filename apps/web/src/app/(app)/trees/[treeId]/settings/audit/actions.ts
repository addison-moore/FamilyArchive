"use server";

import { requireMemberRole } from "@familyarchive/auth";
import { parsePageSize } from "@familyarchive/shared";
import { redirect } from "next/navigation";

import { auditUrl, parseAuditCategory } from "@/lib/audit";

/** Rows per page for the audit log, carried in the URL (admin only). */
export async function setAuditPageSizeAction(formData: FormData): Promise<void> {
  const treeId = String(formData.get("treeId") ?? "");
  await requireMemberRole(treeId, "admin");
  const category = parseAuditCategory(String(formData.get("category") ?? "") || undefined);
  const q = String(formData.get("q") ?? "").trim() || undefined;
  const size = parsePageSize(formData.get("size"));
  redirect(auditUrl(treeId, { category, q, size: size ? String(size) : undefined }));
}

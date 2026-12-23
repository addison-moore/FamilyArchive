import { auditLogs, getDb, users } from "@familyarchive/db";
import { and, count, desc, eq, ilike, isNull, like, or, type SQL } from "drizzle-orm";

import { likePattern } from "@/lib/people";

export type AuditLogRow = typeof auditLogs.$inferSelect;

export interface AuditEntry {
  log: AuditLogRow;
  actorName: string | null;
  actorEmail: string | null;
}

export const AUDIT_CATEGORIES = [
  { key: "people", label: "People & relationships", prefixes: ["person.", "relationship."] },
  { key: "media", label: "Media & tags", prefixes: ["media.", "tag."] },
  { key: "collections", label: "Collections & places", prefixes: ["collection.", "place."] },
  { key: "members", label: "Members & invites", prefixes: ["membership.", "invite.", "account."] },
  {
    key: "archive",
    label: "Archive, exports & trash",
    prefixes: ["tree.", "archive.", "gedcom.", "trash."],
  },
] as const;

export type AuditCategoryKey = (typeof AUDIT_CATEGORIES)[number]["key"];

export interface AuditFilters {
  category?: AuditCategoryKey;
  query?: string;
}

export function parseAuditCategory(value: string | undefined): AuditCategoryKey | undefined {
  if (!value) return undefined;
  return AUDIT_CATEGORIES.some((cat) => cat.key === value)
    ? (value as AuditCategoryKey)
    : undefined;
}

export function auditUrl(treeId: string, params: Record<string, string | undefined> = {}): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const query = search.toString();
  return `/trees/${treeId}/settings/audit${query ? `?${query}` : ""}`;
}

export function auditCategoryCondition(category: AuditCategoryKey): SQL {
  const entry = AUDIT_CATEGORIES.find((cat) => cat.key === category)!;
  return or(...entry.prefixes.map((prefix) => like(auditLogs.action, `${prefix}%`)))!;
}

function auditWhere(treeId: string, filters: AuditFilters): SQL {
  const conditions: SQL[] = [eq(auditLogs.treeId, treeId)];
  if (filters.category) {
    conditions.push(auditCategoryCondition(filters.category));
  }
  const q = filters.query?.trim();
  if (q) {
    const pattern = likePattern(q);
    conditions.push(or(ilike(auditLogs.summary, pattern), ilike(auditLogs.action, pattern))!);
  }
  return and(...conditions)!;
}

export async function countAuditEntries(treeId: string, filters: AuditFilters): Promise<number> {
  const [row] = await getDb()
    .select({ total: count() })
    .from(auditLogs)
    .where(auditWhere(treeId, filters));
  return Number(row?.total ?? 0);
}

export async function listAuditEntriesPage(
  treeId: string,
  filters: AuditFilters,
  page: { limit: number; offset: number },
): Promise<AuditEntry[]> {
  return getDb()
    .select({
      log: auditLogs,
      actorName: users.name,
      actorEmail: users.email,
    })
    .from(auditLogs)
    .leftJoin(users, eq(auditLogs.actorId, users.id))
    .where(auditWhere(treeId, filters))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(page.limit)
    .offset(page.offset);
}

/**
 * Instance-level audit entries (`tree_id IS NULL`), such as archive deletion
 * records that outlive the deleted archive. Owner-only on `/admin/status`.
 */
export async function listInstanceAuditEntries(limit = 20): Promise<AuditEntry[]> {
  return getDb()
    .select({
      log: auditLogs,
      actorName: users.name,
      actorEmail: users.email,
    })
    .from(auditLogs)
    .leftJoin(users, eq(auditLogs.actorId, users.id))
    .where(isNull(auditLogs.treeId))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(limit);
}

/**
 * Audit trail writer. Fire-and-forget from the caller's
 * perspective — an audit failure must never break the user action, so errors
 * are swallowed after logging to stderr. Pass `treeId: null` for instance-level
 * events that must outlive a deleted archive.
 */
export async function recordAudit(entry: {
  treeId: string | null;
  actorId: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  summary: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await getDb()
      .insert(auditLogs)
      .values({
        treeId: entry.treeId,
        actorId: entry.actorId,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        summary: entry.summary,
        metadata: entry.metadata ?? {},
      });
  } catch (error) {
    console.error("audit write failed:", error);
  }
}

/**
 * Who a removed account's audit entries belong to. Removing an account sets their
 * `actorId` to null, which would otherwise read as "system"; `removeUser` records
 * this in each entry's metadata first.
 */
export function formerActorLabel(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const label = (metadata as { formerActor?: unknown }).formerActor;
  return typeof label === "string" ? label : null;
}

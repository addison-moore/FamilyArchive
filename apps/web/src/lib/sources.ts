import { getDb, sources, users } from "@familyarchive/db";
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";

import type { PersonRow } from "@/lib/people";

/**
 * Import provenance queries and parsers. Every DB read is scoped by `treeId`
 * so source metadata never crosses archive boundaries.
 */

export interface SourceStats {
  people: number | null;
  relationships: number | null;
}

export interface SourceHeaderSummary {
  software: string | null;
  version: string | null;
}

export interface ArchiveSource {
  id: string;
  kind: string;
  fileName: string;
  createdAt: Date;
  importerName: string | null;
  importerEmail: string | null;
  stats: SourceStats;
  header: SourceHeaderSummary;
  warnings: string[];
}

export interface SourcesSummary {
  count: number;
  withWarnings: number;
  warningCount: number;
}

/** Safe for public-facing pages: never carries importer identity. */
export interface PersonSourceRef {
  id: string;
  fileName: string;
  createdAt: Date;
}

export interface PersonProvenance {
  primary: PersonSourceRef | null;
  /** Distinct sources brought in via merges, excluding `primary`. */
  merged: PersonSourceRef[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonNegativeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

export function parseSourceStats(raw: unknown): SourceStats {
  const record = asRecord(raw);
  return {
    people: nonNegativeInt(record?.people),
    relationships: nonNegativeInt(record?.relationships),
  };
}

export function parseSourceWarnings(metadata: unknown): string[] {
  const raw = asRecord(metadata)?.warnings;
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

interface HeaderNodeLike {
  tag: string;
  value: string | null;
  children: HeaderNodeLike[];
}

function asHeaderNode(value: unknown): HeaderNodeLike | null {
  const record = asRecord(value);
  if (!record || typeof record.tag !== "string") return null;
  const children = Array.isArray(record.children)
    ? record.children
        .map((child) => asHeaderNode(child))
        .filter((child): child is HeaderNodeLike => child !== null)
    : [];
  return {
    tag: record.tag,
    value: typeof record.value === "string" ? record.value : null,
    children,
  };
}

function findChild(node: HeaderNodeLike, tag: string): HeaderNodeLike | undefined {
  return node.children.find((child) => child.tag === tag);
}

/** Extracts software name and GEDCOM version from a preserved `HEAD` node. */
export function parseGedcomHeaderSummary(metadata: unknown): SourceHeaderSummary {
  const header = asHeaderNode(asRecord(metadata)?.header);
  if (!header) return { software: null, version: null };

  const sour = findChild(header, "SOUR");
  const sourName = sour ? findChild(sour, "NAME")?.value?.trim() : undefined;
  const software = sourName || sour?.value?.trim() || null;

  const gedc = findChild(header, "GEDC");
  const version =
    (gedc ? findChild(gedc, "VERS")?.value?.trim() : undefined) ||
    findChild(header, "VERS")?.value?.trim() ||
    null;

  return { software, version };
}

/**
 * Collects a person's primary `sourceId` and any distinct `sourceId`s recorded
 * on `metadata.merges`, excluding duplicates and the primary source.
 */
export function collectPersonSourceIds(
  sourceId: string | null,
  metadata: unknown,
): { primaryId: string | null; mergedIds: string[] } {
  const primaryId = sourceId?.trim() || null;
  const seen = new Set<string>(primaryId ? [primaryId] : []);
  const mergedIds: string[] = [];

  const merges = asRecord(metadata)?.merges;
  if (Array.isArray(merges)) {
    for (const entry of merges) {
      const raw = asRecord(entry)?.sourceId;
      const mergedSource = typeof raw === "string" ? raw.trim() : "";
      if (mergedSource && !seen.has(mergedSource)) {
        seen.add(mergedSource);
        mergedIds.push(mergedSource);
      }
    }
  }
  return { primaryId, mergedIds };
}

/** URL to the admin Imports view, optionally anchored and focused on one source. */
export function importsUrl(treeId: string, sourceId?: string): string {
  const safeId = sourceId && /^[\w-]{1,64}$/.test(sourceId) ? sourceId : null;
  const base = `/trees/${treeId}/settings/imports`;
  return safeId ? `${base}?source=${encodeURIComponent(safeId)}#source-${safeId}` : base;
}

/** Lightweight counts for the Settings overview card (avoids loading raw headers/warnings). */
export async function sourcesSummary(treeId: string): Promise<SourcesSummary> {
  const warnLen = sql<number>`CASE WHEN jsonb_typeof(${sources.metadata} -> 'warnings') = 'array' THEN jsonb_array_length(${sources.metadata} -> 'warnings') ELSE 0 END`;
  const [row] = await getDb()
    .select({
      count: count(),
      withWarnings: sql<number>`(count(*) filter (where ${warnLen} > 0))::int`,
      warningCount: sql<number>`coalesce(sum(${warnLen}), 0)::int`,
    })
    .from(sources)
    .where(eq(sources.treeId, treeId));
  return {
    count: row?.count ?? 0,
    withWarnings: row?.withWarnings ?? 0,
    warningCount: row?.warningCount ?? 0,
  };
}

/** Full import list for the admin-only Settings → Imports page, newest first. */
export async function listArchiveSources(treeId: string): Promise<ArchiveSource[]> {
  const rows = await getDb()
    .select({
      id: sources.id,
      kind: sources.kind,
      fileName: sources.fileName,
      createdAt: sources.createdAt,
      stats: sources.stats,
      metadata: sources.metadata,
      importerName: users.name,
      importerEmail: users.email,
    })
    .from(sources)
    .leftJoin(users, eq(sources.importedBy, users.id))
    .where(eq(sources.treeId, treeId))
    .orderBy(desc(sources.createdAt), desc(sources.id));

  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    fileName: row.fileName,
    createdAt: row.createdAt,
    importerName: row.importerName,
    importerEmail: row.importerEmail,
    stats: parseSourceStats(row.stats),
    header: parseGedcomHeaderSummary(row.metadata),
    warnings: parseSourceWarnings(row.metadata),
  }));
}

/** Batch lookup of safe source labels for pairs or merge headers, tree-scoped. */
export async function getSourceLabels(
  treeId: string,
  sourceIds: (string | null | undefined)[],
): Promise<Map<string, PersonSourceRef>> {
  const uniqueIds = [...new Set(sourceIds.filter((id): id is string => Boolean(id)))];
  if (uniqueIds.length === 0) return new Map();

  const rows = await getDb()
    .select({
      id: sources.id,
      fileName: sources.fileName,
      createdAt: sources.createdAt,
    })
    .from(sources)
    .where(and(eq(sources.treeId, treeId), inArray(sources.id, uniqueIds)));

  return new Map(rows.map((row) => [row.id, row]));
}

/** All distinct import sources attached to a person (directly or through merges). */
export async function getPersonProvenance(
  treeId: string,
  person: Pick<PersonRow, "sourceId" | "metadata">,
): Promise<PersonProvenance> {
  const { primaryId, mergedIds } = collectPersonSourceIds(person.sourceId, person.metadata);
  const allIds = [...(primaryId ? [primaryId] : []), ...mergedIds];
  if (allIds.length === 0) return { primary: null, merged: [] };

  const byId = await getSourceLabels(treeId, allIds);
  return {
    primary: primaryId ? (byId.get(primaryId) ?? null) : null,
    merged: mergedIds
      .map((id) => byId.get(id))
      .filter((ref): ref is PersonSourceRef => ref !== undefined),
  };
}

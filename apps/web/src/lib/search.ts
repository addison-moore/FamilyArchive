import { collections, getDb, mediaItems, people, personNames, places } from "@familyarchive/db";
import { pageCount, resolvePageNumber } from "@familyarchive/shared";
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import type { CollectionRow } from "@/lib/collections";
import { branchMediaCondition, type MediaRow } from "@/lib/media";
import { likePattern, type PersonRow } from "@/lib/people";

export const SEARCH_PAGE_SIZE = 50;

export const SEARCH_GROUPS = ["people", "media", "collections", "places"] as const;
export type SearchGroup = (typeof SEARCH_GROUPS)[number];

export function parseSearchGroup(value: string | undefined): SearchGroup | undefined {
  if (!value) return undefined;
  return (SEARCH_GROUPS as readonly string[]).includes(value) ? (value as SearchGroup) : undefined;
}

interface SearchFilters {
  mediaType?: string;
  tagId?: string;
  personId?: string;
  uploaderId?: string;
  year?: number;
}

export interface SearchOptions {
  group?: SearchGroup;
  page?: number;
}

export interface PlaceResult {
  id: string;
  displayName: string;
}

export interface SearchGroupResult<T> {
  items: T[];
  total: number;
  hasMore: boolean;
}

export interface SearchResults {
  people: SearchGroupResult<PersonRow>;
  media: SearchGroupResult<MediaRow>;
  collections: SearchGroupResult<CollectionRow>;
  places: SearchGroupResult<PlaceResult>;
  activeGroup?: SearchGroup;
  page: number;
  pageSize: number;
}

function emptyGroup<T>(): SearchGroupResult<T> {
  return { items: [], total: 0, hasMore: false };
}

async function runOverviewGroup<T>(
  skip: boolean,
  fetchRows: (limit: number) => Promise<T[]>,
  countRows: () => Promise<number>,
): Promise<SearchGroupResult<T>> {
  if (skip) return emptyGroup();
  const rows = await fetchRows(SEARCH_PAGE_SIZE + 1);
  if (rows.length <= SEARCH_PAGE_SIZE) {
    return { items: rows, total: rows.length, hasMore: false };
  }
  const total = await countRows();
  return {
    items: rows.slice(0, SEARCH_PAGE_SIZE),
    total,
    hasMore: total > SEARCH_PAGE_SIZE,
  };
}

async function runPagedGroup<T>(
  skip: boolean,
  requestedPage: number,
  fetchPage: (limit: number, offset: number) => Promise<T[]>,
  countRows: () => Promise<number>,
): Promise<{ result: SearchGroupResult<T>; page: number }> {
  if (skip) return { result: emptyGroup(), page: 1 };
  const total = await countRows();
  const totalPages = pageCount(total, SEARCH_PAGE_SIZE);
  const page = resolvePageNumber(requestedPage, totalPages);
  if (total === 0) return { result: emptyGroup(), page: 1 };
  const items = await fetchPage(SEARCH_PAGE_SIZE, (page - 1) * SEARCH_PAGE_SIZE);
  return {
    result: { items, total, hasMore: page < totalPages },
    page,
  };
}

/**
 * Collections overlapping `year`. Built from combinators rather than one raw
 * `sql` fragment on purpose: `and()` parenthesizes the group it builds but not
 * the individual conditions inside it, so a fragment whose own top level is an
 * `or` would bind looser than the surrounding `and` and let its trailing
 * disjuncts escape the `tree_id` scope — matching collections in every archive
 * on the instance. Keeping the `or` inside a combinator keeps it parenthesized.
 */
export function collectionYearCondition(year: number): SQL {
  return or(
    and(
      isNotNull(collections.startYear),
      isNotNull(collections.endYear),
      sql`${year} between ${collections.startYear} and ${collections.endYear}`,
    )!,
    eq(collections.startYear, year),
    eq(collections.endYear, year),
  )!;
}

/**
 * Archive-wide search: Postgres FTS (websearch_to_tsquery) over text
 * bodies — expressions match the GIN indexes from migrations 0006/0009 — plus
 * ILIKE for proper nouns (names, titles, places, tags) where stemming misses.
 * Results grouped by type; optional branch scoping is applied
 * by the caller for people/media via `branchIds`.
 *
 * In overview mode (`options.group` omitted), fetches up to `SEARCH_PAGE_SIZE`
 * per group and reports the exact `total` whenever a group exceeds the cap.
 * In single-group mode (`options.group` set), queries only that group with
 * full offset pagination.
 */
export async function searchArchive(
  treeId: string,
  q: string,
  filters: SearchFilters,
  branchIds: Set<string> | null,
  options: SearchOptions = {},
): Promise<SearchResults> {
  const db = getDb();
  const pattern = likePattern(q);
  const tsQuery = sql`websearch_to_tsquery('english', ${q})`;

  // --- People (names, alternate names, biographies, notes, places) ---
  const peopleTextVector = sql`to_tsvector('english', coalesce(${people.fullName}, '') || ' ' || coalesce(${people.biography}, '') || ' ' || coalesce(${people.notes}, ''))`;
  const peopleConditions: SQL[] = [
    eq(people.treeId, treeId),
    isNull(people.deletedAt),
    or(
      sql`${people.fullName} ILIKE ${pattern}`,
      sql`${peopleTextVector} @@ ${tsQuery}`,
      sql`exists (select 1 from ${personNames} pn where pn.person_id = "people"."id" and pn.name ILIKE ${pattern})`,
      sql`exists (select 1 from ${places} pl where (pl.id = "people"."birth_place_id" or pl.id = "people"."death_place_id") and pl.display_name ILIKE ${pattern})`,
    )!,
  ];
  if (filters.personId) peopleConditions.push(eq(people.id, filters.personId));
  // Branch scope belongs in the query, not after it: filtering the 50 rows the
  // limit already returned dropped real matches whenever the archive-wide top
  // 50 were mostly out-of-branch.
  if (branchIds) {
    peopleConditions.push(branchIds.size > 0 ? inArray(people.id, [...branchIds]) : sql`false`);
  }
  if (filters.year !== undefined) {
    peopleConditions.push(
      or(eq(people.birthYear, filters.year), eq(people.deathYear, filters.year))!,
    );
  }
  const peopleWhere = and(...peopleConditions);
  const fetchPeople = (limit: number, offset = 0) =>
    db
      .select()
      .from(people)
      .where(peopleWhere)
      .orderBy(asc(people.fullName), asc(people.id))
      .limit(limit)
      .offset(offset);
  const countPeople = async () => {
    const [row] = await db.select({ total: count() }).from(people).where(peopleWhere);
    return Number(row?.total ?? 0);
  };

  // --- Media (titles, captions, tags, people tags, OCR, transcription) ---
  const mediaTextVector = sql`to_tsvector('english', coalesce(${mediaItems.title}, '') || ' ' || coalesce(${mediaItems.description}, ''))`;
  const ocrVector = sql`to_tsvector('english', coalesce(${mediaItems.ocrText}, ''))`;
  const transcriptionVector = sql`to_tsvector('english', coalesce(${mediaItems.transcriptionText}, ''))`;
  const mediaConditions: SQL[] = [
    eq(mediaItems.treeId, treeId),
    isNull(mediaItems.deletedAt),
    or(
      sql`${mediaItems.title} ILIKE ${pattern}`,
      sql`${mediaItems.originalFilename} ILIKE ${pattern}`,
      sql`${mediaTextVector} @@ ${tsQuery}`,
      sql`${ocrVector} @@ ${tsQuery}`,
      sql`${transcriptionVector} @@ ${tsQuery}`,
      sql`exists (select 1 from media_tags mt join tags t on t.id = mt.tag_id where mt.media_id = "media_items"."id" and t.name ILIKE ${pattern})`,
      sql`exists (select 1 from media_people mp join people p on p.id = mp.person_id where mp.media_id = "media_items"."id" and p.full_name ILIKE ${pattern} and p.deleted_at is null)`,
      sql`exists (select 1 from media_faces mf join people p on p.id = mf.person_id where mf.media_id = "media_items"."id" and p.full_name ILIKE ${pattern} and p.deleted_at is null)`,
      sql`exists (select 1 from ${places} pl where pl.id = "media_items"."place_id" and pl.display_name ILIKE ${pattern})`,
    )!,
  ];
  if (filters.mediaType) {
    mediaConditions.push(eq(mediaItems.mediaType, filters.mediaType as MediaRow["mediaType"]));
  }
  if (filters.uploaderId) mediaConditions.push(eq(mediaItems.uploaderId, filters.uploaderId));
  if (filters.year !== undefined) mediaConditions.push(eq(mediaItems.dateYear, filters.year));
  if (filters.tagId) {
    mediaConditions.push(
      sql`exists (select 1 from media_tags mt where mt.media_id = "media_items"."id" and mt.tag_id = ${filters.tagId})`,
    );
  }
  if (filters.personId) {
    mediaConditions.push(
      sql`(exists (select 1 from media_people mp where mp.media_id = "media_items"."id" and mp.person_id = ${filters.personId})
        or exists (select 1 from media_faces mf where mf.media_id = "media_items"."id" and mf.person_id = ${filters.personId}))`,
    );
  }
  // In the query, for the reason given on the people query above.
  if (branchIds) mediaConditions.push(branchMediaCondition(branchIds));
  const mediaWhere = and(...mediaConditions);
  const fetchMedia = (limit: number, offset = 0) =>
    db
      .select()
      .from(mediaItems)
      .where(mediaWhere)
      .orderBy(desc(mediaItems.createdAt), desc(mediaItems.id))
      .limit(limit)
      .offset(offset);
  const countMedia = async () => {
    const [row] = await db.select({ total: count() }).from(mediaItems).where(mediaWhere);
    return Number(row?.total ?? 0);
  };

  // --- Collections (name/description; archive-wide in both scopes) ---
  const collectionConditions: SQL[] = [
    eq(collections.treeId, treeId),
    or(
      sql`${collections.name} ILIKE ${pattern}`,
      sql`${collections.description} ILIKE ${pattern}`,
    )!,
  ];
  if (filters.year !== undefined) {
    collectionConditions.push(collectionYearCondition(filters.year));
  }
  const collectionWhere = and(...collectionConditions);
  const fetchCollections = (limit: number, offset = 0) =>
    db
      .select()
      .from(collections)
      .where(collectionWhere)
      .orderBy(asc(collections.name), asc(collections.id))
      .limit(limit)
      .offset(offset);
  const countCollections = async () => {
    const [row] = await db.select({ total: count() }).from(collections).where(collectionWhere);
    return Number(row?.total ?? 0);
  };

  // --- Places (display name) ---
  const placeWhere = and(eq(places.treeId, treeId), sql`${places.displayName} ILIKE ${pattern}`);
  const fetchPlaces = (limit: number, offset = 0) =>
    db
      .select({ id: places.id, displayName: places.displayName })
      .from(places)
      .where(placeWhere)
      .orderBy(asc(places.displayName), asc(places.id))
      .limit(limit)
      .offset(offset);
  const countPlaces = async () => {
    const [row] = await db.select({ total: count() }).from(places).where(placeWhere);
    return Number(row?.total ?? 0);
  };

  const skipNonMedia = Boolean(filters.mediaType);

  if (options.group) {
    const requestedPage = options.page ?? 1;
    const base: SearchResults = {
      people: emptyGroup(),
      media: emptyGroup(),
      collections: emptyGroup(),
      places: emptyGroup(),
      activeGroup: options.group,
      page: 1,
      pageSize: SEARCH_PAGE_SIZE,
    };
    if (options.group === "people") {
      const { result, page } = await runPagedGroup(
        skipNonMedia,
        requestedPage,
        fetchPeople,
        countPeople,
      );
      return { ...base, people: result, page };
    }
    if (options.group === "media") {
      const { result, page } = await runPagedGroup(false, requestedPage, fetchMedia, countMedia);
      return { ...base, media: result, page };
    }
    if (options.group === "collections") {
      const { result, page } = await runPagedGroup(
        skipNonMedia,
        requestedPage,
        fetchCollections,
        countCollections,
      );
      return { ...base, collections: result, page };
    }
    const { result, page } = await runPagedGroup(
      skipNonMedia,
      requestedPage,
      fetchPlaces,
      countPlaces,
    );
    return { ...base, places: result, page };
  }

  const [peopleResult, mediaResult, collectionsResult, placesResult] = await Promise.all([
    runOverviewGroup(skipNonMedia, (limit) => fetchPeople(limit), countPeople),
    runOverviewGroup(false, (limit) => fetchMedia(limit), countMedia),
    runOverviewGroup(skipNonMedia, (limit) => fetchCollections(limit), countCollections),
    runOverviewGroup(skipNonMedia, (limit) => fetchPlaces(limit), countPlaces),
  ]);

  return {
    people: peopleResult,
    media: mediaResult,
    collections: collectionsResult,
    places: placesResult,
    page: 1,
    pageSize: SEARCH_PAGE_SIZE,
  };
}

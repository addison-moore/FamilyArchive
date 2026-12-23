import { requireTreeRole } from "@familyarchive/auth";
import { getDb, tags, treeMemberships, users } from "@familyarchive/db";
import { MEDIA_TYPE_LABELS, MEDIA_TYPES, pageCount } from "@familyarchive/shared";
import { asc, eq } from "drizzle-orm";
import Link from "next/link";

import { buttonClass, Card, inputClass, subtleButtonClass } from "@/components/form";
import { MediaThumb } from "@/components/media-thumb";
import { PersonPicker } from "@/components/person-picker";
import { PersonAvatar } from "@/components/person-summary";
import { ScopeToggle } from "@/components/scope-toggle";
import { PageHeader } from "@/components/ui";
import { resolveView } from "@/lib/branch";
import { thumbUrls } from "@/lib/media";
import { getPersonChoice, personLifespan } from "@/lib/people";
import {
  parseSearchGroup,
  searchArchive,
  type SearchGroup,
  type SearchGroupResult,
  type SearchResults,
} from "@/lib/search";

const GROUP_LABELS: Record<SearchGroup, string> = {
  people: "People",
  media: "Media",
  collections: "Collections",
  places: "Places",
};

const GROUP_NOUNS: Record<SearchGroup, string> = {
  people: "people",
  media: "media items",
  collections: "collections",
  places: "places",
};

/** Archive search: grouped results, filters, branch scope, and per-group pagination. */
export default async function SearchPage({
  params,
  searchParams,
}: {
  params: Promise<{ treeId: string }>;
  searchParams: Promise<{
    q?: string;
    type?: string;
    tag?: string;
    person?: string;
    uploader?: string;
    year?: string;
    scope?: string;
    group?: string;
    page?: string;
  }>;
}) {
  const { treeId } = await params;
  const { user, isMember } = await requireTreeRole(treeId, "viewer");
  const {
    q,
    type,
    tag,
    person,
    uploader,
    year,
    scope: scopeParam,
    group: groupParam,
    page: pageParam,
  } = await searchParams;
  const query = q?.trim() ?? "";
  const activeGroup = parseSearchGroup(groupParam);
  const requestedPage = pageParam ? Number(pageParam) : 1;

  const db = getDb();
  const [view, treeTags, filteredPerson, uploaders] = await Promise.all([
    resolveView(isMember ? (user?.id ?? null) : null, treeId, scopeParam),
    db.select().from(tags).where(eq(tags.treeId, treeId)).orderBy(asc(tags.name)),
    person ? getPersonChoice(treeId, person) : null,
    // Public mode opens the archive's content, not the list of who belongs to it:
    // anonymous visitors were being shown every member's name in this filter.
    isMember
      ? db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(treeMemberships)
          .innerJoin(users, eq(treeMemberships.userId, users.id))
          .where(eq(treeMemberships.treeId, treeId))
      : [],
  ]);

  const yearNumber = year && /^\d{1,4}$/.test(year) ? Number(year) : undefined;
  let results: SearchResults | null = null;
  if (query.length >= 2) {
    results = await searchArchive(
      treeId,
      query,
      {
        mediaType: type || undefined,
        tagId: tag || undefined,
        personId: person || undefined,
        uploaderId: uploader || undefined,
        year: yearNumber,
      },
      view.branchIds,
      { group: activeGroup, page: requestedPage },
    );
  }
  const mediaThumbs = results
    ? await thumbUrls(
        treeId,
        results.media.items.map((m) => m.id),
      )
    : new Map<string, string>();
  const total = results
    ? results.people.total + results.media.total + results.collections.total + results.places.total
    : 0;

  const scopeInUrl = scopeParam === "all" || scopeParam === "branch" ? scopeParam : undefined;

  const searchHref = (overrides: { group?: SearchGroup | null; page?: number | null }) => {
    const next = new URLSearchParams();
    if (query) next.set("q", query);
    if (type) next.set("type", type);
    if (tag) next.set("tag", tag);
    if (person) next.set("person", person);
    if (uploader) next.set("uploader", uploader);
    if (year) next.set("year", year);
    if (scopeInUrl) next.set("scope", scopeInUrl);
    const nextGroup = overrides.group === undefined ? activeGroup : overrides.group;
    if (nextGroup) next.set("group", nextGroup);
    if (overrides.page && overrides.page > 1) next.set("page", String(overrides.page));
    const qs = next.toString();
    return qs ? `/trees/${treeId}/search?${qs}` : `/trees/${treeId}/search`;
  };

  const renderGroupHeading = (group: SearchGroup, groupResult: SearchGroupResult<unknown>) => (
    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-lg font-semibold">
        {GROUP_LABELS[group]}{" "}
        {!activeGroup && groupResult.hasMore
          ? `(showing first ${groupResult.items.length} of ${groupResult.total})`
          : `(${groupResult.total})`}
      </h2>
      {!activeGroup && groupResult.hasMore && (
        <Link
          href={searchHref({ group, page: 1 })}
          className="text-sm font-medium text-accent-700 hover:underline"
        >
          See all {groupResult.total} {GROUP_NOUNS[group]} →
        </Link>
      )}
    </div>
  );

  const renderGroupFooter = (group: SearchGroup, groupResult: SearchGroupResult<unknown>) => {
    if (!activeGroup) {
      if (!groupResult.hasMore) return null;
      return (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-sm text-archive-700">
          <span>
            Showing first {groupResult.items.length} of {groupResult.total} {GROUP_NOUNS[group]}.
          </span>
          <Link
            href={searchHref({ group, page: 1 })}
            className="font-medium text-accent-700 hover:underline"
          >
            See all {groupResult.total} {GROUP_NOUNS[group]} →
          </Link>
        </div>
      );
    }

    if (!results) return null;
    const totalPages = pageCount(groupResult.total, results.pageSize);
    const first = groupResult.total === 0 ? 0 : (results.page - 1) * results.pageSize + 1;
    const last = first + groupResult.items.length - 1;
    return (
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-archive-700">
        <span>
          Showing {first}–{last} of {groupResult.total} {GROUP_NOUNS[group]}
        </span>
        {totalPages > 1 && (
          <nav aria-label="Pagination" className="flex items-center gap-2">
            {results.page > 1 ? (
              <Link
                href={searchHref({ group, page: results.page - 1 })}
                className={`${subtleButtonClass} no-underline`}
              >
                Previous
              </Link>
            ) : (
              <span
                aria-disabled="true"
                className={`${subtleButtonClass} opacity-50 hover:bg-surface`}
              >
                Previous
              </span>
            )}
            <span className="tabular-nums">
              Page {results.page} of {totalPages}
            </span>
            {results.page < totalPages ? (
              <Link
                href={searchHref({ group, page: results.page + 1 })}
                className={`${subtleButtonClass} no-underline`}
              >
                Next
              </Link>
            ) : (
              <span
                aria-disabled="true"
                className={`${subtleButtonClass} opacity-50 hover:bg-surface`}
              >
                Next
              </span>
            )}
          </nav>
        )}
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Search">
        {isMember && (
          <ScopeToggle
            treeId={treeId}
            basePath={`/trees/${treeId}/search`}
            scope={view.scope}
            params={{ q: query, type, tag, person, uploader, year, group: activeGroup }}
            anchorName={view.anchorName}
          />
        )}
      </PageHeader>

      <form method="GET" className="mb-6 max-w-4xl space-y-2">
        {scopeInUrl && <input type="hidden" name="scope" value={scopeInUrl} />}
        <div className="flex gap-2">
          <input
            name="q"
            defaultValue={query}
            required
            minLength={2}
            placeholder="Search names, places, stories…"
            className={`${inputClass} min-w-0 flex-1`}
          />
          <button type="submit" className={buttonClass}>
            Search
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          <select name="type" defaultValue={type ?? ""} className={inputClass}>
            <option value="">Any media type</option>
            {MEDIA_TYPES.map((mediaType) => (
              <option key={mediaType} value={mediaType}>
                {MEDIA_TYPE_LABELS[mediaType]}
              </option>
            ))}
          </select>
          <select name="tag" defaultValue={tag ?? ""} className={inputClass}>
            <option value="">Any tag</option>
            {treeTags.map((treeTag) => (
              <option key={treeTag.id} value={treeTag.id}>
                {treeTag.name}
              </option>
            ))}
          </select>
          <PersonPicker
            // A new filter in the URL means a new starting point, not an edit of this one.
            key={person ?? ""}
            treeId={treeId}
            name="person"
            ariaLabel="Filter by person"
            placeholder="Anyone"
            initial={filteredPerson}
          />
          {isMember && (
            <select name="uploader" defaultValue={uploader ?? ""} className={inputClass}>
              <option value="">Any uploader</option>
              {uploaders.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name ?? u.email}
                </option>
              ))}
            </select>
          )}
          <input
            name="year"
            type="number"
            min={1}
            max={9999}
            defaultValue={year ?? ""}
            placeholder="Year"
            className={inputClass}
          />
        </div>
      </form>

      {activeGroup && results && (
        <div className="mb-4">
          <Link
            href={searchHref({ group: null, page: null })}
            className={`${subtleButtonClass} no-underline`}
          >
            ← All result groups
          </Link>
        </div>
      )}

      {!results ? (
        <Card>
          <p className="text-sm text-archive-700">
            Search across people, biographies, notes, media, tags, OCR&apos;d documents,
            transcriptions, collections, and places. Enter at least two characters.
          </p>
        </Card>
      ) : total === 0 ? (
        <Card>
          <p className="text-sm text-archive-700">
            No {activeGroup ? GROUP_NOUNS[activeGroup] : "results"} for “{query}”
            {view.scope === "branch" ? " in your branch — try the Everyone scope." : "."}
          </p>
        </Card>
      ) : (
        <div className="space-y-8">
          {results.people.items.length > 0 && (
            <section>
              {renderGroupHeading("people", results.people)}
              <ul className="divide-y divide-archive-100 rounded-xl border border-archive-100 bg-surface shadow-sm">
                {results.people.items.map((p) => (
                  <li key={p.id}>
                    <Link
                      href={`/trees/${treeId}/people/${p.id}`}
                      className="flex items-center gap-3 px-4 py-3 hover:bg-archive-50"
                    >
                      <PersonAvatar name={p.fullName} />
                      <div className="min-w-0">
                        <div className="truncate font-medium">{p.fullName}</div>
                        {personLifespan(p) && (
                          <div className="text-sm text-archive-700">{personLifespan(p)}</div>
                        )}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
              {renderGroupFooter("people", results.people)}
            </section>
          )}

          {results.media.items.length > 0 && (
            <section>
              {renderGroupHeading("media", results.media)}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                {results.media.items.map((m) => (
                  <MediaThumb
                    key={m.id}
                    treeId={treeId}
                    media={m}
                    thumbUrl={mediaThumbs.get(m.id)}
                  />
                ))}
              </div>
              {renderGroupFooter("media", results.media)}
            </section>
          )}

          {results.collections.items.length > 0 && (
            <section>
              {renderGroupHeading("collections", results.collections)}
              <ul className="divide-y divide-archive-100 rounded-xl border border-archive-100 bg-surface shadow-sm">
                {results.collections.items.map((c) => (
                  <li key={c.id}>
                    <Link
                      href={`/trees/${treeId}/collections/${c.id}`}
                      className="block px-4 py-3 hover:bg-archive-50"
                    >
                      <span className="font-medium">🗂 {c.name}</span>
                      {c.description && (
                        <span className="ml-2 text-sm text-archive-700">{c.description}</span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
              {renderGroupFooter("collections", results.collections)}
            </section>
          )}

          {results.places.items.length > 0 && (
            <section>
              {renderGroupHeading("places", results.places)}
              <ul className="flex flex-wrap gap-2">
                {results.places.items.map((place) => (
                  <li key={place.id}>
                    <Link
                      href={`/trees/${treeId}/places/${place.id}`}
                      className="inline-block rounded-full bg-archive-100 px-3 py-1.5 text-sm no-underline hover:bg-archive-200/70"
                    >
                      📍 {place.displayName}
                    </Link>
                  </li>
                ))}
              </ul>
              {renderGroupFooter("places", results.places)}
            </section>
          )}
        </div>
      )}
    </div>
  );
}

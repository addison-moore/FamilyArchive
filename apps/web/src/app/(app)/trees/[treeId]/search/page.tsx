import { requireTreeRole } from "@familyarchive/auth";
import { getDb, tags, users, treeMemberships } from "@familyarchive/db";
import { MEDIA_TYPE_LABELS, MEDIA_TYPES } from "@familyarchive/shared";
import { asc, eq } from "drizzle-orm";
import Link from "next/link";

import { buttonClass, Card, inputClass } from "@/components/form";
import { MediaThumb } from "@/components/media-thumb";
import { PersonPicker } from "@/components/person-picker";
import { PersonAvatar } from "@/components/person-summary";
import { ScopeToggle } from "@/components/scope-toggle";
import { PageHeader } from "@/components/ui";
import { resolveView } from "@/lib/branch";
import { thumbUrls } from "@/lib/media";
import { getPersonChoice, personLifespan } from "@/lib/people";
import { searchArchive, type SearchResults } from "@/lib/search";

/** Archive search: grouped results, filters, branch scope. */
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
  }>;
}) {
  const { treeId } = await params;
  const { user, isMember } = await requireTreeRole(treeId, "viewer");
  const { q, type, tag, person, uploader, year, scope: scopeParam } = await searchParams;
  const query = q?.trim() ?? "";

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
    );
  }
  const mediaThumbs = results
    ? await thumbUrls(
        treeId,
        results.media.map((m) => m.id),
      )
    : new Map<string, string>();
  const total = results
    ? results.people.length +
      results.media.length +
      results.collections.length +
      results.places.length
    : 0;

  const scopeInUrl = scopeParam === "all" || scopeParam === "branch" ? scopeParam : undefined;

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Search">
        {isMember && (
          <ScopeToggle
            treeId={treeId}
            basePath={`/trees/${treeId}/search`}
            scope={view.scope}
            params={{ q: query, type, tag, person, uploader, year }}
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
            No results for “{query}”
            {view.scope === "branch" ? " in your branch — try the Everyone scope." : "."}
          </p>
        </Card>
      ) : (
        <div className="space-y-8">
          {results.people.length > 0 && (
            <section>
              <h2 className="mb-3 text-lg font-semibold">People ({results.people.length})</h2>
              <ul className="divide-y divide-archive-100 rounded-xl border border-archive-100 bg-surface shadow-sm">
                {results.people.map((p) => (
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
            </section>
          )}

          {results.media.length > 0 && (
            <section>
              <h2 className="mb-3 text-lg font-semibold">Media ({results.media.length})</h2>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                {results.media.map((m) => (
                  <MediaThumb
                    key={m.id}
                    treeId={treeId}
                    media={m}
                    thumbUrl={mediaThumbs.get(m.id)}
                  />
                ))}
              </div>
            </section>
          )}

          {results.collections.length > 0 && (
            <section>
              <h2 className="mb-3 text-lg font-semibold">
                Collections ({results.collections.length})
              </h2>
              <ul className="divide-y divide-archive-100 rounded-xl border border-archive-100 bg-surface shadow-sm">
                {results.collections.map((c) => (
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
            </section>
          )}

          {results.places.length > 0 && (
            <section>
              <h2 className="mb-3 text-lg font-semibold">Places ({results.places.length})</h2>
              <ul className="flex flex-wrap gap-2">
                {results.places.map((place) => (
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
            </section>
          )}
        </div>
      )}
    </div>
  );
}

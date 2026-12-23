import { requireTreeRole } from "@familyarchive/auth";
import { collections, getDb, places, tags } from "@familyarchive/db";
import {
  DEFAULT_PAGE_SIZE,
  isBrowserRenderableImage,
  MEDIA_TYPE_LABELS,
  MEDIA_TYPES,
  pageCount,
  parsePageSize,
  resolvePageNumber,
  treeRoleAtLeast,
  UPLOAD_MIME_TYPES,
} from "@familyarchive/shared";
import { asc, eq } from "drizzle-orm";
import Link from "next/link";

import { setMediaPageSizeAction } from "./actions";

import { Card, inputClass, subtleButtonClass } from "@/components/form";
import { ListPager } from "@/components/list-pager";
import { MediaGrid } from "@/components/media-grid";
import { MediaUpload } from "@/components/media-upload";
import { PersonPicker } from "@/components/person-picker";
import { QUOTA_FULL_ADMIN_MESSAGE, QUOTA_FULL_MESSAGE, quotaState } from "@/lib/quota";
import { ScopeToggle } from "@/components/scope-toggle";
import { TrashedNotice } from "@/components/trashed-notice";
import { Alert, PageHeader, SegmentedLinks } from "@/components/ui";
import { resolveView } from "@/lib/branch";
import { countMedia, listMedia, mediaUrl, thumbUrls } from "@/lib/media";
import { getPersonChoice } from "@/lib/people";
import { tagsUrl } from "@/lib/tags";
import { trashUrl } from "@/lib/trash";

function parseFilterYear(raw: string | undefined): number | undefined {
  if (!raw || !/^\d{1,4}$/.test(raw.trim())) return undefined;
  const year = Number(raw.trim());
  return year >= 1 && year <= 9999 ? year : undefined;
}

/** Media library grid: all/my-uploads, type, tag, person, place, and date filters. */
export default async function MediaPage({
  params,
  searchParams,
}: {
  params: Promise<{ treeId: string }>;
  searchParams: Promise<{
    type?: string;
    tag?: string;
    person?: string;
    place?: string;
    from?: string;
    to?: string;
    mine?: string;
    scope?: string;
    collection?: string;
    page?: string;
    size?: string;
    trashed?: string;
    bulk?: string;
    count?: string;
    label?: string;
    error?: string;
  }>;
}) {
  const { treeId } = await params;
  const { user, role, isMember } = await requireTreeRole(treeId, "viewer");
  const {
    type,
    tag,
    person,
    place,
    from,
    to,
    mine,
    scope: scopeParam,
    collection,
    page: pageParam,
    size: sizeParam,
    trashed,
    bulk,
    count: bulkCountParam,
    label: bulkLabel,
    error,
  } = await searchParams;

  const yearFrom = parseFilterYear(from);
  const yearTo = parseFilterYear(to);
  const fromParam = yearFrom !== undefined ? String(yearFrom) : undefined;
  const toParam = yearTo !== undefined ? String(yearTo) : undefined;

  const view = await resolveView(isMember ? (user?.id ?? null) : null, treeId, scopeParam);
  // Branch scope is part of the query, not a post-filter: applied afterwards it
  // would interact with paging to produce short pages.
  const filters = {
    type,
    tagId: tag,
    personId: person,
    placeId: place,
    yearFrom,
    yearTo,
    uploaderId: mine && isMember && user ? user.id : undefined,
    collectionId: collection,
    branchIds: view.branchIds,
  };

  const size = parsePageSize(sizeParam) ?? DEFAULT_PAGE_SIZE;
  const total = await countMedia(treeId, filters);
  const totalPages = pageCount(total, size);
  const page = resolvePageNumber(pageParam, totalPages);

  const canUpload = treeRoleAtLeast(role, "contributor");
  const canOpenTrash = treeRoleAtLeast(role, "editor");
  const canEmptyTrash = treeRoleAtLeast(role, "admin");

  // Previously the grid loaded every media row in the archive, then fanned out
  // two more unbounded id lookups over the result.
  const [mediaList, treeTags, treePlaces, treeCollections, filteredPerson] = await Promise.all([
    listMedia(treeId, filters, { limit: size, offset: (page - 1) * size }),
    getDb().select().from(tags).where(eq(tags.treeId, treeId)).orderBy(asc(tags.name)),
    getDb()
      .select({ id: places.id, displayName: places.displayName })
      .from(places)
      .where(eq(places.treeId, treeId))
      .orderBy(asc(places.displayName)),
    canUpload
      ? getDb()
          .select({ id: collections.id, name: collections.name })
          .from(collections)
          .where(eq(collections.treeId, treeId))
          .orderBy(asc(collections.name))
      : [],
    person ? getPersonChoice(treeId, person) : null,
  ]);

  const thumbs = await thumbUrls(
    treeId,
    mediaList.map((m) => m.id),
  );
  const accept = Object.keys(UPLOAD_MIME_TYPES).join(",");
  const storage = canUpload ? await quotaState() : null;
  const storagePercent = storage?.percent ?? 0;
  const showUpload = canUpload && storagePercent < 100;

  const scopeInUrl = scopeParam === "all" || scopeParam === "branch" ? scopeParam : undefined;

  const returnSearch = new URLSearchParams();
  if (type) returnSearch.set("type", type);
  if (tag) returnSearch.set("tag", tag);
  if (person) returnSearch.set("person", person);
  if (place) returnSearch.set("place", place);
  if (fromParam) returnSearch.set("from", fromParam);
  if (toParam) returnSearch.set("to", toParam);
  if (mine) returnSearch.set("mine", mine);
  if (scopeInUrl) returnSearch.set("scope", scopeInUrl);
  if (collection) returnSearch.set("collection", collection);
  if (page > 1) returnSearch.set("page", String(page));
  if (sizeParam) returnSearch.set("size", String(size));
  const returnQuery = returnSearch.toString();

  const bulkCount = Number(bulkCountParam);
  const bulkNoun = bulkCount === 1 ? "item" : "items";

  const gridItems = mediaList.map((media) => ({
    id: media.id,
    label: media.title || media.originalFilename,
    mediaType: media.mediaType,
    processingStatus: media.processingStatus,
    imageSrc:
      thumbs.get(media.id) ??
      (isBrowserRenderableImage(media.mimeType) ? mediaUrl(treeId, media.id) : null),
  }));

  const viewQuery = (mineValue: boolean) => {
    const params = new URLSearchParams();
    if (type) params.set("type", type);
    if (tag) params.set("tag", tag);
    if (person) params.set("person", person);
    if (place) params.set("place", place);
    if (fromParam) params.set("from", fromParam);
    if (toParam) params.set("to", toParam);
    if (collection) params.set("collection", collection);
    if (mineValue) params.set("mine", "1");
    if (scopeInUrl) params.set("scope", scopeInUrl);
    const query = params.toString();
    return `/trees/${treeId}/media${query ? `?${query}` : ""}`;
  };

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Media">
        {showUpload && <MediaUpload treeId={treeId} accept={accept} />}
        {canOpenTrash && (
          <>
            {/* The upload button pushes itself to the end of the row. Without it, this has to. */}
            <Link
              href={tagsUrl(treeId)}
              className={`${subtleButtonClass} no-underline ${showUpload ? "" : "ml-auto"}`}
            >
              Tags
            </Link>
            <Link href={trashUrl(treeId, "media")} className={`${subtleButtonClass} no-underline`}>
              Trash
            </Link>
          </>
        )}
      </PageHeader>

      {trashed && canOpenTrash && <TrashedNotice treeId={treeId} kind="media" id={trashed} />}
      {error && (
        <Alert tone="danger" className="mb-4">
          {error}
        </Alert>
      )}
      {bulk === "tagged" && bulkCount > 0 && (
        <Alert tone="success" className="mb-4">
          Tagged {bulkCount} {bulkNoun}
          {bulkLabel ? ` with “${bulkLabel}”` : ""}.
        </Alert>
      )}
      {bulk === "collected" && bulkCount > 0 && (
        <Alert tone="success" className="mb-4">
          Added {bulkCount} {bulkNoun}
          {bulkLabel ? ` to “${bulkLabel}”` : ""}.
        </Alert>
      )}
      {bulk === "deleted" && bulkCount > 0 && (
        <Alert tone="success" className="mb-4">
          Moved {bulkCount} {bulkNoun} to Trash.
          {canOpenTrash && (
            <>
              {" "}
              <Link href={trashUrl(treeId, "media")} className="underline">
                Open Trash
              </Link>
            </>
          )}
        </Alert>
      )}

      {storagePercent >= 100 ? (
        <Alert tone="danger" className="mb-4">
          {canEmptyTrash ? QUOTA_FULL_ADMIN_MESSAGE : QUOTA_FULL_MESSAGE}
          {canEmptyTrash && (
            <>
              {" "}
              <Link href={trashUrl(treeId, "media")} className="underline">
                Open Trash
              </Link>
            </>
          )}
        </Alert>
      ) : (
        storagePercent >= 90 && (
          <Alert tone="warn" className="mb-4">
            Storage is almost full ({storagePercent}% used).
          </Alert>
        )
      )}

      <div className="mb-6 flex flex-wrap items-center gap-3">
        {isMember && (
          <SegmentedLinks
            label="Whose uploads to show"
            items={[
              { href: viewQuery(false), label: "All media", active: !mine },
              { href: viewQuery(true), label: "My uploads", active: Boolean(mine) },
            ]}
          />
        )}
        {isMember && (
          <ScopeToggle
            treeId={treeId}
            basePath={`/trees/${treeId}/media`}
            scope={view.scope}
            params={{ type, tag, person, place, from: fromParam, to: toParam, mine, collection }}
            anchorName={view.anchorName}
          />
        )}
        <form
          method="GET"
          className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center xl:ml-auto"
        >
          {mine && <input type="hidden" name="mine" value="1" />}
          {collection && <input type="hidden" name="collection" value={collection} />}
          {scopeInUrl && <input type="hidden" name="scope" value={scopeInUrl} />}
          <select name="type" defaultValue={type ?? ""} className={`${inputClass} sm:w-auto`}>
            <option value="">All types</option>
            {MEDIA_TYPES.map((mediaType) => (
              <option key={mediaType} value={mediaType}>
                {MEDIA_TYPE_LABELS[mediaType]}
              </option>
            ))}
          </select>
          <select
            name="tag"
            defaultValue={tag ?? ""}
            className={`${inputClass} sm:w-auto sm:max-w-48`}
          >
            <option value="">All tags</option>
            {treeTags.map((treeTag) => (
              <option key={treeTag.id} value={treeTag.id}>
                {treeTag.name}
              </option>
            ))}
          </select>
          {treePlaces.length > 0 && (
            <select
              name="place"
              aria-label="Filter by place"
              defaultValue={place ?? ""}
              className={`${inputClass} col-span-2 sm:w-auto sm:max-w-48`}
            >
              <option value="">All places</option>
              {treePlaces.map((treePlace) => (
                <option key={treePlace.id} value={treePlace.id}>
                  {treePlace.displayName}
                </option>
              ))}
            </select>
          )}
          <input
            name="from"
            type="number"
            min={1}
            max={9999}
            aria-label="From year"
            defaultValue={fromParam ?? ""}
            placeholder="From year"
            className={`${inputClass} sm:w-28`}
          />
          <input
            name="to"
            type="number"
            min={1}
            max={9999}
            aria-label="To year"
            defaultValue={toParam ?? ""}
            placeholder="To year"
            className={`${inputClass} sm:w-24`}
          />
          <PersonPicker
            // A new filter in the URL means a new starting point, not an edit of this one.
            key={person ?? ""}
            treeId={treeId}
            name="person"
            ariaLabel="Filter by person"
            placeholder="Anyone"
            initial={filteredPerson}
            className="col-span-2 sm:w-64"
          />
          <button type="submit" className={`${subtleButtonClass} col-span-2 sm:w-auto`}>
            Filter
          </button>
        </form>
      </div>

      {mediaList.length === 0 ? (
        <Card>
          <p className="text-sm text-archive-700">
            {canUpload
              ? "No media yet — upload the first photos, videos, or documents."
              : "No media in this archive yet."}
          </p>
        </Card>
      ) : (
        <MediaGrid
          treeId={treeId}
          items={gridItems}
          canSelect={canUpload}
          canDelete={canOpenTrash}
          collections={treeCollections}
          returnQuery={returnQuery}
        />
      )}

      {total > 0 && (
        <ListPager
          basePath={`/trees/${treeId}/media`}
          params={{
            type,
            tag,
            person,
            place,
            from: fromParam,
            to: toParam,
            mine,
            scope: scopeInUrl,
            collection,
            ...(sizeParam ? { size: String(size) } : {}),
          }}
          page={page}
          totalPages={totalPages}
          shown={mediaList.length}
          total={total}
          size={size}
          label="items"
          sizeAction={setMediaPageSizeAction}
          actionFields={{ treeId }}
        />
      )}
    </div>
  );
}

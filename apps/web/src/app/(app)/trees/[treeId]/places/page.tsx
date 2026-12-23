import { requireTreeRole } from "@familyarchive/auth";
import {
  DEFAULT_PAGE_SIZE,
  pageCount,
  parsePageSize,
  resolvePageNumber,
} from "@familyarchive/shared";
import Link from "next/link";

import { Card, inputClass, subtleButtonClass } from "@/components/form";
import { ListPager } from "@/components/list-pager";
import { Alert, Badge, PageHeader } from "@/components/ui";
import { countPlaces, listPlacesPage, placeUrl } from "@/lib/places";

import { setPlacesPageSizeAction } from "./actions";

/** Archive places directory: browse, search, and jump to linked people & media. */
export default async function PlacesPage({
  params,
  searchParams,
}: {
  params: Promise<{ treeId: string }>;
  searchParams: Promise<{
    q?: string;
    page?: string;
    size?: string;
    deleted?: string;
  }>;
}) {
  const { treeId } = await params;
  await requireTreeRole(treeId, "viewer");
  const { q, page: pageParam, size: sizeParam, deleted } = await searchParams;
  const query = q?.trim() || undefined;

  const sizeInUrl = parsePageSize(sizeParam);
  const size = sizeInUrl ?? DEFAULT_PAGE_SIZE;
  const total = await countPlaces(treeId, query);
  const totalPages = pageCount(total, size);
  const page = resolvePageNumber(pageParam, totalPages);
  const placesList = await listPlacesPage(treeId, query, {
    limit: size,
    offset: (page - 1) * size,
  });

  const listParams = {
    ...(query ? { q: query } : {}),
    ...(sizeInUrl ? { size: String(sizeInUrl) } : {}),
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader
        title="Places"
        description="Locations referenced by people and media in this archive. Open any place to see who and what is linked to it, or to rename and merge spelling variants."
        actions={
          <Link href={`/trees/${treeId}/people`} className={`${subtleButtonClass} no-underline`}>
            ← People
          </Link>
        }
      />

      {deleted && <Alert tone="success">Unused place deleted.</Alert>}

      <form method="GET" className="flex items-center gap-2">
        {sizeInUrl && <input type="hidden" name="size" value={sizeInUrl} />}
        <input
          name="q"
          defaultValue={query ?? ""}
          placeholder="Filter places…"
          aria-label="Filter places"
          className={`${inputClass} min-w-0 flex-1`}
        />
        <button type="submit" className={subtleButtonClass}>
          Filter
        </button>
      </form>

      {total === 0 ? (
        <Card>
          <p className="text-sm text-archive-700">
            {query
              ? `No places match “${query}”.`
              : "No places yet — places appear automatically when you add birth/death places to people or locations to media."}
          </p>
        </Card>
      ) : (
        <>
          <ul className="divide-y divide-archive-100 rounded-xl border border-archive-100 bg-surface shadow-sm">
            {placesList.map((place) => {
              const unused = place.peopleCount === 0 && place.mediaCount === 0;
              return (
                <li key={place.id}>
                  <Link
                    href={placeUrl(treeId, place.id)}
                    className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 no-underline hover:bg-archive-50"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-archive-900">
                        📍 {place.displayName}
                      </div>
                      {place.notes && (
                        <p className="truncate text-xs text-archive-700">{place.notes}</p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2 text-xs text-archive-700">
                      {unused ? (
                        <Badge tone="neutral">Unused</Badge>
                      ) : (
                        <>
                          {place.peopleCount > 0 && (
                            <span>
                              {place.peopleCount} {place.peopleCount === 1 ? "person" : "people"}
                            </span>
                          )}
                          {place.peopleCount > 0 && place.mediaCount > 0 && <span>·</span>}
                          {place.mediaCount > 0 && <span>{place.mediaCount} media</span>}
                        </>
                      )}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
          <ListPager
            basePath={`/trees/${treeId}/places`}
            params={listParams}
            page={page}
            totalPages={totalPages}
            shown={placesList.length}
            total={total}
            size={size}
            label="places"
            sizeAction={setPlacesPageSizeAction}
            actionFields={{ treeId }}
          />
        </>
      )}
    </div>
  );
}

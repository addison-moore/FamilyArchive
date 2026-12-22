import { AuthorizationError, requireMemberRole } from "@familyarchive/auth";
import {
  DEFAULT_PAGE_SIZE,
  pageCount,
  parsePageSize,
  resolvePageNumber,
} from "@familyarchive/shared";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Card, subtleButtonClass } from "@/components/form";
import { ListPager } from "@/components/list-pager";
import { PersonAvatar } from "@/components/person-summary";
import { PageHeader } from "@/components/ui";
import { findDuplicatePairs } from "@/lib/duplicates";
import { personLifespan } from "@/lib/people";
import { getSourceLabels } from "@/lib/sources";

import { setDuplicatesPageSizeAction } from "./actions";

/** Possible-duplicates review with merge entry points. */
export default async function DuplicatesPage({
  params,
  searchParams,
}: {
  params: Promise<{ treeId: string }>;
  searchParams: Promise<{ page?: string; size?: string }>;
}) {
  const { treeId } = await params;
  try {
    await requireMemberRole(treeId, "editor");
  } catch (error) {
    if (error instanceof AuthorizationError) notFound();
    throw error;
  }
  const { page: pageParam, size: sizeParam } = await searchParams;

  const pairs = await findDuplicatePairs(treeId);
  const sizeInUrl = parsePageSize(sizeParam);
  const size = sizeInUrl ?? DEFAULT_PAGE_SIZE;
  const totalPages = pageCount(pairs.length, size);
  const page = resolvePageNumber(pageParam, totalPages);
  const offset = (page - 1) * size;
  const pagePairs = pairs.slice(offset, offset + size);

  const sourceLabels = await getSourceLabels(
    treeId,
    pagePairs.flatMap((pair) => [pair.a.sourceId, pair.b.sourceId]),
  );

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Possible duplicates"
        description="People with the same name and compatible birth years — usually from overlapping GEDCOM imports. To merge people with different spellings, open either person's profile and choose “Merge with…”."
      />
      {pairs.length === 0 ? (
        <Card>
          <p className="text-sm text-archive-700">
            No possible duplicates found. If two people have different spellings, open either
            person&apos;s profile and choose <strong>Merge with…</strong>
          </p>
        </Card>
      ) : (
        <>
          <ul className="space-y-3">
            {pagePairs.map((pair) => (
              <li key={`${pair.a.id}-${pair.b.id}`}>
                <Card>
                  <div className="flex flex-wrap items-center gap-4">
                    <div className="grid min-w-0 flex-1 basis-full gap-4 sm:basis-0 sm:grid-cols-2">
                      {[pair.a, pair.b].map((person) => {
                        const source = person.sourceId ? sourceLabels.get(person.sourceId) : null;
                        return (
                          <div key={person.id} className="flex min-w-0 items-center gap-3">
                            <PersonAvatar name={person.fullName} />
                            <div className="min-w-0">
                              <Link
                                href={`/trees/${treeId}/people/${person.id}`}
                                className="font-medium hover:text-accent-600"
                              >
                                {person.fullName}
                              </Link>
                              <div className="text-xs text-archive-700">
                                {personLifespan(person) ?? "no dates"}
                              </div>
                              <div className="truncate text-xs text-archive-700">
                                {source ? `from ${source.fileName}` : "added manually"}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <Link
                      href={`/trees/${treeId}/people/${pair.a.id}/merge/${pair.b.id}`}
                      className={`${subtleButtonClass} no-underline`}
                    >
                      Compare &amp; merge
                    </Link>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
          <ListPager
            basePath={`/trees/${treeId}/duplicates`}
            params={sizeInUrl ? { size: String(sizeInUrl) } : {}}
            page={page}
            totalPages={totalPages}
            shown={pagePairs.length}
            total={pairs.length}
            size={size}
            label="pairs"
            sizeAction={setDuplicatesPageSizeAction}
            actionFields={{ treeId }}
          />
        </>
      )}
    </div>
  );
}

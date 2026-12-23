import { AuthorizationError, requireMemberRole } from "@familyarchive/auth";
import {
  DEFAULT_PAGE_SIZE,
  pageCount,
  parsePageSize,
  resolvePageNumber,
} from "@familyarchive/shared";
import Link from "next/link";
import { notFound } from "next/navigation";

import {
  buttonClass,
  Card,
  dangerButtonClass,
  FormError,
  inputClass,
  subtleButtonClass,
} from "@/components/form";
import { ListPager } from "@/components/list-pager";
import { Alert, Badge, PageHeader } from "@/components/ui";
import { countTags, listAllTags, listTagsPage, MAX_TAG_NAME_LENGTH, tagsUrl } from "@/lib/tags";

import { deleteTagAction, mergeTagAction, renameTagAction, setTagsPageSizeAction } from "./actions";

/** Editor+ tag management: browse counts, rename, merge spelling variants, or delete tags. */
export default async function TagsPage({
  params,
  searchParams,
}: {
  params: Promise<{ treeId: string }>;
  searchParams: Promise<{
    q?: string;
    page?: string;
    size?: string;
    saved?: string;
    merged?: string;
    deleted?: string;
    error?: string;
  }>;
}) {
  const { treeId } = await params;
  try {
    await requireMemberRole(treeId, "editor");
  } catch (error) {
    if (error instanceof AuthorizationError) notFound();
    throw error;
  }

  const { q, page: pageParam, size: sizeParam, saved, merged, deleted, error } = await searchParams;
  const query = q?.trim() || undefined;

  const sizeInUrl = parsePageSize(sizeParam);
  const size = sizeInUrl ?? DEFAULT_PAGE_SIZE;
  const [total, allTags] = await Promise.all([countTags(treeId, query), listAllTags(treeId)]);
  const totalPages = pageCount(total, size);
  const page = resolvePageNumber(pageParam, totalPages);
  const tagList = await listTagsPage(treeId, query, {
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
        title="Tags"
        description="Media tags across this archive. Rename typos, merge spelling variants, or remove unused tags."
        actions={
          <Link href={`/trees/${treeId}/media`} className={`${subtleButtonClass} no-underline`}>
            ← Media
          </Link>
        }
      />

      <FormError message={error} />
      {saved && <Alert tone="success">Tag renamed.</Alert>}
      {merged && <Alert tone="success">Tags merged.</Alert>}
      {deleted && <Alert tone="success">Tag deleted.</Alert>}

      <form method="GET" className="flex items-center gap-2">
        {sizeInUrl && <input type="hidden" name="size" value={sizeInUrl} />}
        <input
          name="q"
          defaultValue={query ?? ""}
          placeholder="Filter tags…"
          aria-label="Filter tags"
          className={`${inputClass} min-w-0 flex-1`}
        />
        <button type="submit" className={subtleButtonClass}>
          Filter
        </button>
        {query && (
          <Link
            href={tagsUrl(treeId, { size: sizeInUrl ? String(sizeInUrl) : undefined })}
            className="text-sm text-archive-700 hover:underline"
          >
            Clear
          </Link>
        )}
      </form>

      {total === 0 ? (
        <Card>
          <p className="text-sm text-archive-700">
            {query
              ? `No tags match “${query}”.`
              : "No tags yet — tags appear here once you add them to photos, documents, or other media."}
          </p>
        </Card>
      ) : (
        <>
          <ul className="divide-y divide-archive-100 rounded-xl border border-archive-100 bg-surface shadow-sm">
            {tagList.map((tag) => {
              const mergeTargets = allTags.filter((other) => other.id !== tag.id);
              return (
                <li key={tag.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-medium text-archive-900">#{tag.name}</span>
                      {tag.mediaCount === 0 ? (
                        <Badge tone="neutral">Unused</Badge>
                      ) : (
                        <Link
                          href={`/trees/${treeId}/media?tag=${tag.id}`}
                          className="text-xs text-accent-700 hover:underline"
                        >
                          {tag.mediaCount} {tag.mediaCount === 1 ? "item" : "items"}
                        </Link>
                      )}
                    </div>
                  </div>

                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs font-medium text-archive-700 hover:text-archive-900">
                      Manage tag
                    </summary>
                    <div className="mt-3 space-y-3 border-t border-archive-100 pt-3">
                      <form action={renameTagAction} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="treeId" value={treeId} />
                        <input type="hidden" name="tagId" value={tag.id} />
                        {query && <input type="hidden" name="q" value={query} />}
                        {sizeInUrl && <input type="hidden" name="size" value={sizeInUrl} />}
                        {page > 1 && <input type="hidden" name="page" value={page} />}
                        <input
                          name="name"
                          required
                          maxLength={MAX_TAG_NAME_LENGTH}
                          defaultValue={tag.name}
                          aria-label={`New name for ${tag.name}`}
                          className={`${inputClass} min-w-44 flex-1`}
                        />
                        <button type="submit" className={buttonClass}>
                          Rename
                        </button>
                      </form>

                      {mergeTargets.length > 0 && (
                        <form action={mergeTagAction} className="flex flex-wrap items-center gap-2">
                          <input type="hidden" name="treeId" value={treeId} />
                          <input type="hidden" name="tagId" value={tag.id} />
                          {query && <input type="hidden" name="q" value={query} />}
                          {sizeInUrl && <input type="hidden" name="size" value={sizeInUrl} />}
                          {page > 1 && <input type="hidden" name="page" value={page} />}
                          <select
                            name="targetTagId"
                            required
                            defaultValue=""
                            aria-label={`Merge ${tag.name} into`}
                            className={`${inputClass} min-w-44 flex-1`}
                          >
                            <option value="" disabled>
                              Merge into another tag…
                            </option>
                            {mergeTargets.map((target) => (
                              <option key={target.id} value={target.id}>
                                #{target.name}
                              </option>
                            ))}
                          </select>
                          <button type="submit" className={subtleButtonClass}>
                            Merge
                          </button>
                        </form>
                      )}

                      <form action={deleteTagAction} className="flex flex-wrap items-center gap-3">
                        <input type="hidden" name="treeId" value={treeId} />
                        <input type="hidden" name="tagId" value={tag.id} />
                        {query && <input type="hidden" name="q" value={query} />}
                        {sizeInUrl && <input type="hidden" name="size" value={sizeInUrl} />}
                        {page > 1 && <input type="hidden" name="page" value={page} />}
                        <button type="submit" className={dangerButtonClass}>
                          Delete tag
                        </button>
                        {tag.mediaCount > 0 && (
                          <span className="text-xs text-archive-700">
                            Removes this tag from {tag.mediaCount}{" "}
                            {tag.mediaCount === 1 ? "media item" : "media items"} (files stay
                            untouched).
                          </span>
                        )}
                      </form>
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
          <ListPager
            basePath={`/trees/${treeId}/tags`}
            params={listParams}
            page={page}
            totalPages={totalPages}
            shown={tagList.length}
            total={total}
            size={size}
            label="tags"
            sizeAction={setTagsPageSizeAction}
            actionFields={{ treeId }}
          />
        </>
      )}
    </div>
  );
}

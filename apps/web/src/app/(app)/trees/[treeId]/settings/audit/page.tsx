import { AuthorizationError, requireMemberRole } from "@familyarchive/auth";
import { getEnv } from "@familyarchive/config";
import {
  DEFAULT_PAGE_SIZE,
  pageCount,
  parsePageSize,
  resolvePageNumber,
} from "@familyarchive/shared";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Card, inputClass, subtleButtonClass } from "@/components/form";
import { ListPager } from "@/components/list-pager";
import { PageHeader } from "@/components/ui";
import {
  AUDIT_CATEGORIES,
  auditUrl,
  countAuditEntries,
  formerActorLabel,
  listAuditEntriesPage,
  parseAuditCategory,
} from "@/lib/audit";

import { setAuditPageSizeAction } from "./actions";

/** Admin-only audit view with category filter, search, and pagination. */
export default async function AuditPage({
  params,
  searchParams,
}: {
  params: Promise<{ treeId: string }>;
  searchParams: Promise<{ category?: string; q?: string; page?: string; size?: string }>;
}) {
  const { treeId } = await params;
  try {
    await requireMemberRole(treeId, "admin");
  } catch (error) {
    if (error instanceof AuthorizationError) notFound();
    throw error;
  }

  const { category: categoryParam, q, page: pageParam, size: sizeParam } = await searchParams;
  const category = parseAuditCategory(categoryParam);
  const query = q?.trim() || undefined;
  const sizeInUrl = parsePageSize(sizeParam);
  const size = sizeInUrl ?? DEFAULT_PAGE_SIZE;

  const filters = { category, query };
  const total = await countAuditEntries(treeId, filters);
  const totalPages = pageCount(total, size);
  const page = resolvePageNumber(pageParam, totalPages);
  const entries = await listAuditEntriesPage(treeId, filters, {
    limit: size,
    offset: (page - 1) * size,
  });

  const retention = getEnv().AUDIT_RETENTION_DAYS;
  const hasFilters = Boolean(category || query);
  const listParams = {
    ...(category ? { category } : {}),
    ...(query ? { q: query } : {}),
    ...(sizeInUrl ? { size: String(sizeInUrl) } : {}),
  };

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageHeader
        title="Audit log"
        description={
          <>
            Retention: {retention > 0 ? `${retention} day(s)` : "forever (default)"} — configured
            via <code>AUDIT_RETENTION_DAYS</code>. {total} {hasFilters ? "matching" : ""}{" "}
            {total === 1 ? "entry" : "entries"}.
          </>
        }
        actions={
          <Link href={`/trees/${treeId}/settings`} className={`${subtleButtonClass} no-underline`}>
            ← Settings
          </Link>
        }
      />

      <form method="GET" className="flex flex-wrap items-center gap-2">
        {sizeInUrl && <input type="hidden" name="size" value={sizeInUrl} />}
        <select
          name="category"
          defaultValue={category ?? ""}
          aria-label="Filter by category"
          className={`${inputClass} w-auto`}
        >
          <option value="">All categories</option>
          {AUDIT_CATEGORIES.map((cat) => (
            <option key={cat.key} value={cat.key}>
              {cat.label}
            </option>
          ))}
        </select>
        <input
          name="q"
          defaultValue={query ?? ""}
          placeholder="Filter by summary or action…"
          aria-label="Filter audit entries"
          className={`${inputClass} min-w-48 flex-1`}
        />
        <button type="submit" className={subtleButtonClass}>
          Filter
        </button>
        {hasFilters && (
          <Link
            href={auditUrl(treeId, { size: sizeInUrl ? String(sizeInUrl) : undefined })}
            className="text-sm text-archive-700 hover:underline"
          >
            Clear
          </Link>
        )}
      </form>

      {total === 0 ? (
        <Card>
          <p className="text-sm text-archive-700">
            {hasFilters ? "No audit entries match those filters." : "No audit entries yet."}
          </p>
        </Card>
      ) : (
        <>
          {/* On a phone each row stacks into its own short block rather than the
              whole table scrolling sideways. A screen reader loses the row and cell
              semantics at that width, but keeps the same reading order. */}
          <div className="rounded-xl border border-archive-100 bg-surface shadow-sm">
            <table className="block w-full text-sm sm:table">
              <thead className="hidden sm:table-header-group">
                <tr className="border-b border-archive-100 text-left text-xs text-archive-700">
                  <th className="px-4 py-2.5 font-medium">When</th>
                  <th className="px-4 py-2.5 font-medium">Who</th>
                  <th className="px-4 py-2.5 font-medium">Action</th>
                  <th className="px-4 py-2.5 font-medium">Summary</th>
                </tr>
              </thead>
              <tbody className="block divide-y divide-archive-100 sm:table-row-group">
                {entries.map((entry) => (
                  <tr key={entry.log.id} className="block space-y-1 px-4 py-3 sm:table-row sm:p-0">
                    <td className="block text-archive-700 sm:table-cell sm:px-4 sm:py-2.5 sm:whitespace-nowrap">
                      {entry.log.createdAt.toLocaleString("en-US", {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </td>
                    <td className="block sm:table-cell sm:px-4 sm:py-2.5 sm:whitespace-nowrap">
                      {entry.actorName ??
                        entry.actorEmail ??
                        formerActorLabel(entry.log.metadata) ??
                        "system"}
                    </td>
                    <td className="block sm:table-cell sm:px-4 sm:py-2.5 sm:whitespace-nowrap">
                      <code className="rounded bg-archive-100 px-1.5 py-0.5 text-xs">
                        {entry.log.action}
                      </code>
                    </td>
                    <td className="block sm:table-cell sm:px-4 sm:py-2.5">{entry.log.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ListPager
            basePath={`/trees/${treeId}/settings/audit`}
            params={listParams}
            page={page}
            totalPages={totalPages}
            shown={entries.length}
            total={total}
            size={size}
            label="entries"
            sizeAction={setAuditPageSizeAction}
            actionFields={{ treeId }}
          />
        </>
      )}
    </div>
  );
}

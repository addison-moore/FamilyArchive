import { AuthorizationError, requireMemberRole } from "@familyarchive/auth";
import Link from "next/link";
import { notFound } from "next/navigation";

import {
  Card,
  disclosureBodyClass,
  disclosureClass,
  disclosureSummaryClass,
  subtleButtonClass,
} from "@/components/form";
import { Badge, PageHeader } from "@/components/ui";
import { listArchiveSources, type ArchiveSource } from "@/lib/sources";

/** Cap rendered warning items so a very noisy file cannot bloat the DOM. */
const MAX_WARNINGS_SHOWN = 200;

function formatCounts(source: ArchiveSource): string {
  const parts: string[] = [];
  if (source.stats.people !== null) {
    parts.push(`${source.stats.people} ${source.stats.people === 1 ? "person" : "people"}`);
  }
  if (source.stats.relationships !== null) {
    parts.push(
      `${source.stats.relationships} ${source.stats.relationships === 1 ? "relationship" : "relationships"}`,
    );
  }
  return parts.join(" · ");
}

function headerLabel(source: ArchiveSource): string | null {
  const parts: string[] = [];
  if (source.header.software) parts.push(source.header.software);
  if (source.header.version) parts.push(`GEDCOM ${source.header.version}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Admin-only import provenance history and warning log. */
export default async function ImportsPage({
  params,
  searchParams,
}: {
  params: Promise<{ treeId: string }>;
  searchParams: Promise<{ source?: string }>;
}) {
  const { treeId } = await params;
  try {
    await requireMemberRole(treeId, "admin");
  } catch (error) {
    if (error instanceof AuthorizationError) notFound();
    throw error;
  }
  const { source: focusedId } = await searchParams;
  const list = await listArchiveSources(treeId);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="Imports"
        description="GEDCOM files imported into this archive, newest first. Imported people and relationships stay linked to their source."
        actions={
          <Link
            href={`/trees/import?target=${treeId}`}
            className={`${subtleButtonClass} no-underline`}
          >
            Import GEDCOM
          </Link>
        }
      />

      {list.length === 0 ? (
        <Card>
          <p className="text-sm text-archive-700">
            No GEDCOM imports yet.{" "}
            <Link
              href={`/trees/import?target=${treeId}`}
              className="text-accent-600 hover:underline"
            >
              Import a GEDCOM file
            </Link>{" "}
            to add family records with full provenance.
          </p>
        </Card>
      ) : (
        <ul className="space-y-4">
          {list.map((source) => {
            const focused = focusedId === source.id;
            const header = headerLabel(source);
            const counts = formatCounts(source);
            const shownWarnings = source.warnings.slice(0, MAX_WARNINGS_SHOWN);
            const omitted = source.warnings.length - shownWarnings.length;

            return (
              <li
                key={source.id}
                id={`source-${source.id}`}
                className={`scroll-mt-20 rounded-xl border bg-surface p-5 shadow-sm sm:p-6 ${
                  focused ? "border-accent-600/50 ring-2 ring-accent-600/20" : "border-archive-100"
                }`}
              >
                <div className="flex flex-wrap items-start gap-2">
                  <h2 className="min-w-48 flex-1 text-base font-semibold [overflow-wrap:anywhere]">
                    {source.fileName}
                  </h2>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {header && <Badge>{header}</Badge>}
                    {source.warnings.length > 0 && (
                      <Badge tone="warn">
                        {source.warnings.length}{" "}
                        {source.warnings.length === 1 ? "warning" : "warnings"}
                      </Badge>
                    )}
                  </div>
                </div>

                <p className="mt-1 text-sm text-archive-700">
                  Imported{" "}
                  {source.createdAt.toLocaleString("en-US", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}{" "}
                  by {source.importerName ?? source.importerEmail ?? "a former member"}
                </p>

                {counts && <p className="mt-1 text-sm text-archive-700">{counts}</p>}

                {source.warnings.length === 0 ? (
                  <p className="mt-3 text-xs text-archive-700">No warnings recorded.</p>
                ) : (
                  <details
                    open={focused || source.warnings.length <= 5}
                    className={`${disclosureClass} mt-3`}
                  >
                    <summary className={disclosureSummaryClass}>
                      {source.warnings.length}{" "}
                      {source.warnings.length === 1 ? "warning" : "warnings"} recorded
                    </summary>
                    <div className={disclosureBodyClass}>
                      <ul className="max-h-72 list-disc space-y-1.5 overflow-y-auto pl-5 text-xs text-archive-700">
                        {shownWarnings.map((warning, index) => (
                          <li key={index} className="[overflow-wrap:anywhere]">
                            {warning}
                          </li>
                        ))}
                      </ul>
                      {omitted > 0 && (
                        <p className="text-xs text-archive-700">
                          Showing the first {MAX_WARNINGS_SHOWN} of {source.warnings.length}{" "}
                          warnings.
                        </p>
                      )}
                    </div>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

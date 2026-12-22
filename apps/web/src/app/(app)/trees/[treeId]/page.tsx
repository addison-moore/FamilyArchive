import { requireTreeRole } from "@familyarchive/auth";
import { treeRoleAtLeast } from "@familyarchive/shared";
import Link from "next/link";
import type { ReactNode } from "react";

import { buttonClass, Card, FormError } from "@/components/form";
import { PersonSummary } from "@/components/person-summary";
import { TreeNodeActions } from "@/components/tree-node-actions";
import { TreeWorkspace } from "@/components/tree-workspace";
import { Alert, SegmentedLinks } from "@/components/ui";
import { profilePhotoUrl } from "@/lib/media";
import { getPerson, getRelationshipGraph, personBirthSortKey, personLifespan } from "@/lib/people";
import { importsUrl } from "@/lib/sources";
import {
  buildTreeGraph,
  isTreeViewMode,
  TREE_VIEW_MODES,
  type TreeViewMode,
} from "@/lib/tree-graph";
import { resolveStartingPerson } from "@/lib/tree-graph";
import type { TreeGraphPayload } from "@/lib/tree-visibility";

const MODE_LABELS: Record<TreeViewMode, ReactNode> = {
  // The long label would wrap the toggle onto two lines on a phone.
  both: (
    <>
      <span className="sm:hidden">Both</span>
      <span className="hidden sm:inline">Ancestors &amp; descendants</span>
    </>
  ),
  ancestors: "Ancestors",
  descendants: "Descendants",
};

/** Default tree page: the interactive family tree. */
export default async function TreePage({
  params,
  searchParams,
}: {
  params: Promise<{ treeId: string }>;
  searchParams: Promise<{
    selected?: string;
    mode?: string;
    error?: string;
    imported?: string;
    people?: string;
    rels?: string;
    /** Count of import warnings; the messages live on the source record. */
    warn?: string;
    source?: string;
  }>;
}) {
  const { treeId } = await params;
  const { user, role, isMember } = await requireTreeRole(treeId, "viewer");
  const {
    selected,
    mode: modeRaw,
    error,
    imported,
    people,
    rels,
    warn,
    source,
  } = await searchParams;
  const mode: TreeViewMode = isTreeViewMode(modeRaw) ? modeRaw : "both";

  const startPerson = await resolveStartingPerson(user?.id ?? null, treeId);

  if (!startPerson) {
    return (
      <div className="mx-auto max-w-xl">
        <Card>
          <h1 className="mb-2 text-xl font-semibold">This archive is empty</h1>
          <p className="mb-4 text-sm text-archive-700">
            Add the first family member to start building the tree.
          </p>
          {treeRoleAtLeast(role, "editor") ? (
            <Link href={`/trees/${treeId}/people/new`} className={`${buttonClass} no-underline`}>
              Add the first person
            </Link>
          ) : (
            <p className="text-sm text-archive-700">
              Ask an editor or admin to add the first person.
            </p>
          )}
        </Card>
      </div>
    );
  }

  const graph = await buildTreeGraph(treeId, startPerson.id, mode);
  // Visibility and layout run client-side (collapsible branches); the page
  // ships only the plain graph data.
  const payload: TreeGraphPayload = {
    startId: startPerson.id,
    people: graph.people.map(({ person, generation }) => ({
      id: person.id,
      fullName: person.fullName,
      lifespan: personLifespan(person),
      birthSortKey: personBirthSortKey(person),
      generation,
      verified: person.verified,
    })),
    parentEdges: graph.parentEdges.map((e) => ({
      id: e.id,
      from: e.fromPersonId,
      to: e.toPersonId,
    })),
    partnerEdges: graph.partnerEdges.map((e) => ({
      id: e.id,
      from: e.fromPersonId,
      to: e.toPersonId,
    })),
  };

  const selectedPerson = (selected ? await getPerson(treeId, selected) : null) ?? startPerson;
  const [selectedGraph, selectedPhotoUrl] = await Promise.all([
    getRelationshipGraph(treeId, selectedPerson.id),
    profilePhotoUrl(treeId, selectedPerson.profileMediaId),
  ]);

  const modeQuery = (m: TreeViewMode) => {
    const params = new URLSearchParams();
    if (m !== "both") params.set("mode", m);
    if (selectedPerson.id !== startPerson.id) params.set("selected", selectedPerson.id);
    const query = params.toString();
    return `/trees/${treeId}${query ? `?${query}` : ""}`;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <h1 className="sr-only">Family tree</h1>
      <FormError message={error} className="mb-4" />
      {imported && (
        <Alert className="mb-4">
          GEDCOM import complete: {people ?? "?"} people and {rels ?? "?"} relationships.{" "}
          {warn && (
            <span className="text-warn">
              {warn} warning{warn === "1" ? "" : "s"} recorded
              {treeRoleAtLeast(role, "admin") ? (
                <>
                  {" "}
                  (
                  <Link href={importsUrl(treeId, source)} className="underline">
                    view warnings
                  </Link>
                  )
                </>
              ) : null}
              .{" "}
            </span>
          )}
          {treeRoleAtLeast(role, "editor") && (
            <Link href={`/trees/${treeId}/duplicates`} className="text-accent-600 hover:underline">
              Review possible duplicates
            </Link>
          )}
        </Alert>
      )}
      <div className="mb-3 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2">
        <SegmentedLinks
          label="Who to show"
          items={TREE_VIEW_MODES.map((m) => ({
            href: modeQuery(m),
            label: MODE_LABELS[m],
            active: m === mode,
          }))}
        />
        <span className="min-w-0 truncate text-sm text-archive-700">
          starting from {startPerson.fullName}
        </span>
      </div>

      <TreeWorkspace
        treeId={treeId}
        graph={payload}
        selectedId={selectedPerson.id}
        summary={
          <PersonSummary
            treeId={treeId}
            person={selectedPerson}
            graph={selectedGraph}
            role={role}
            photoUrl={selectedPhotoUrl}
          />
        }
        actions={
          isMember && (
            <TreeNodeActions
              treeId={treeId}
              personId={selectedPerson.id}
              isStart={selectedPerson.id === startPerson.id}
              mode={mode}
              role={role}
            />
          )
        }
      />
    </div>
  );
}

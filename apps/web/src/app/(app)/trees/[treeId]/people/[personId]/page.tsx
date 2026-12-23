import { requireTreeRole } from "@familyarchive/auth";
import {
  formatDateParts,
  GENDER_LABELS,
  PARENT_RELATIONSHIP_TYPES,
  PARTNER_RELATIONSHIP_TYPES,
  RELATIONSHIP_TYPE_LABELS,
  treeRoleAtLeast,
} from "@familyarchive/shared";
import type { RelationshipType } from "@familyarchive/shared";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import {
  buttonClass,
  Card,
  disclosureBodyClass,
  disclosureClass,
  disclosureSummaryClass,
  Field,
  FormError,
  inputClass,
  subtleButtonClass,
  textButtonClass,
} from "@/components/form";
import { MediaThumb } from "@/components/media-thumb";
import { MergeWithControl } from "@/components/merge-with-control";
import { PersonPicker } from "@/components/person-picker";
import { SuggestForm } from "@/components/suggest-form";
import { PersonAvatar } from "@/components/person-summary";
import { Alert } from "@/components/ui";
import { listMediaForPerson, profilePhotoUrl, thumbUrls } from "@/lib/media";
import {
  countPeople,
  getPerson,
  getPersonNames,
  getPlaceName,
  getRelationshipGraph,
  personLifespan,
  type RelatedPerson,
} from "@/lib/people";
import { getPersonProvenance, importsUrl, type PersonSourceRef } from "@/lib/sources";

import { addRelationshipAction, removeRelationshipAction } from "../actions";

function RelationGroup({
  title,
  treeId,
  personId,
  related,
  canEdit,
}: {
  title: string;
  treeId: string;
  personId: string;
  related: RelatedPerson[];
  canEdit: boolean;
}) {
  if (related.length === 0) return null;
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold text-archive-700">{title}</h3>
      <ul className="space-y-2">
        {related.map((item) => (
          <li key={item.relationshipId} className="flex items-center gap-3">
            <PersonAvatar name={item.person.fullName} />
            <div className="min-w-0 flex-1">
              <Link
                href={`/trees/${treeId}/people/${item.person.id}`}
                className="font-medium hover:text-accent-600"
              >
                {item.person.fullName}
              </Link>
              <div className="text-xs text-archive-700">
                {RELATIONSHIP_TYPE_LABELS[item.type]}
                {personLifespan(item.person) ? ` · ${personLifespan(item.person)}` : ""}
              </div>
            </div>
            {canEdit && (
              <form action={removeRelationshipAction}>
                <input type="hidden" name="treeId" value={treeId} />
                <input type="hidden" name="personId" value={personId} />
                <input type="hidden" name="relationshipId" value={item.relationshipId} />
                <button type="submit" className={textButtonClass} title="Remove relationship">
                  remove
                </button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AddRelationshipForm({
  treeId,
  personId,
  direction,
  label,
  types,
}: {
  treeId: string;
  personId: string;
  direction: "parent" | "child" | "partner";
  label: string;
  types: readonly RelationshipType[];
}) {
  return (
    <details className={disclosureClass}>
      <summary className={disclosureSummaryClass}>{label}</summary>
      <form action={addRelationshipAction} className={disclosureBodyClass}>
        <input type="hidden" name="treeId" value={treeId} />
        <input type="hidden" name="personId" value={personId} />
        <input type="hidden" name="direction" value={direction} />
        <div className="grid gap-3 sm:grid-cols-3">
          <PersonPicker
            treeId={treeId}
            name="otherPersonId"
            label="Person"
            required
            excludeIds={[personId]}
          />
          <Field label="Type">
            <select name="type" className={inputClass}>
              {types.map((type) => (
                <option key={type} value={type}>
                  {RELATIONSHIP_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Note (optional)">
            <input name="notes" maxLength={2000} className={inputClass} />
          </Field>
        </div>
        <button type="submit" className={subtleButtonClass}>
          Add
        </button>
      </form>
    </details>
  );
}

export default async function PersonProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ treeId: string; personId: string }>;
  searchParams: Promise<{ error?: string; dupWarning?: string; merged?: string }>;
}) {
  const { treeId, personId } = await params;
  const { role, isMember } = await requireTreeRole(treeId, "viewer");
  const { error, dupWarning, merged } = await searchParams;

  const person = await getPerson(treeId, personId);
  if (!person) notFound();

  // Possible-duplicate warning after creation; tree-scoped lookups only.
  const dupPeople = dupWarning
    ? (
        await Promise.all(
          dupWarning
            .split(",")
            .slice(0, 5)
            .map((id) => getPerson(treeId, id)),
        )
      ).filter((p): p is NonNullable<typeof p> => p !== null)
    : [];

  const canEdit = treeRoleAtLeast(role, "editor");
  const isAdmin = treeRoleAtLeast(role, "admin");
  const [graph, names, birthPlace, deathPlace, peopleCount, taggedMedia, photoUrl, provenance] =
    await Promise.all([
      getRelationshipGraph(treeId, personId),
      getPersonNames(personId),
      getPlaceName(person.birthPlaceId),
      getPlaceName(person.deathPlaceId),
      canEdit ? countPeople(treeId) : 0,
      listMediaForPerson(treeId, personId),
      profilePhotoUrl(treeId, person.profileMediaId),
      getPersonProvenance(treeId, person),
    ]);
  const personThumbs = await thumbUrls(
    treeId,
    taggedMedia.slice(0, 10).map((m) => m.id),
  );

  const birthText = formatDateParts({
    year: person.birthYear,
    month: person.birthMonth,
    day: person.birthDay,
    approx: person.birthApprox,
  });
  const deathText = formatDateParts({
    year: person.deathYear,
    month: person.deathMonth,
    day: person.deathDay,
    approx: person.deathApprox,
  });

  const renderPlaceLink = (placeId: string | null, name: string | null) =>
    placeId && name ? (
      <Link href={`/trees/${treeId}/places/${placeId}`} className="text-accent-600 hover:underline">
        {name}
      </Link>
    ) : null;

  const facts: { label: string; value: ReactNode }[] = [];
  if (birthText || birthPlace) {
    facts.push({
      label: "Born",
      value: (
        <>
          {birthText}
          {birthText && birthPlace ? " · " : ""}
          {renderPlaceLink(person.birthPlaceId, birthPlace)}
        </>
      ),
    });
  }
  if (deathText || deathPlace) {
    facts.push({
      label: "Died",
      value: (
        <>
          {deathText}
          {deathText && deathPlace ? " · " : ""}
          {renderPlaceLink(person.deathPlaceId, deathPlace)}
        </>
      ),
    });
  }
  if (person.gender !== "unknown") {
    facts.push({
      label: "Gender",
      value:
        person.gender === "custom"
          ? (person.genderCustom ?? "Custom")
          : GENDER_LABELS[person.gender],
    });
  }

  const renderSourceRef = (source: PersonSourceRef) => {
    const date = source.createdAt.toLocaleDateString("en-US", { dateStyle: "medium" });
    return (
      <>
        {isAdmin ? (
          <Link href={importsUrl(treeId, source.id)} className="text-accent-600 hover:underline">
            {source.fileName}
          </Link>
        ) : (
          <span className="font-medium text-archive-800">{source.fileName}</span>
        )}{" "}
        ({date})
      </>
    );
  };
  const hasProvenance = provenance.primary !== null || provenance.merged.length > 0;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <FormError message={error} />
      {merged && (
        <Alert>
          Merge complete — relationships, media tags, face tags, and names were consolidated here,
          and both records&apos; provenance is preserved.
        </Alert>
      )}
      {dupPeople.length > 0 && (
        <Alert tone="warn">
          <strong>Possible duplicate:</strong> similar people already exist —{" "}
          {dupPeople.map((dup, index) => (
            <span key={dup.id}>
              {index > 0 && ", "}
              <Link
                href={`/trees/${treeId}/people/${dup.id}`}
                className="text-accent-600 hover:underline"
              >
                {dup.fullName}
                {personLifespan(dup) ? ` (${personLifespan(dup)})` : ""}
              </Link>
              {treeRoleAtLeast(role, "editor") && (
                <>
                  {" "}
                  <Link
                    href={`/trees/${treeId}/people/${personId}/merge/${dup.id}`}
                    className="text-accent-600 hover:underline"
                  >
                    (compare &amp; merge)
                  </Link>
                </>
              )}
            </span>
          ))}
          .
        </Alert>
      )}

      <div className="relative">
        <Card>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <PersonAvatar name={person.fullName} size="lg" photoUrl={photoUrl} />
            <div className="min-w-48 flex-1">
              <h1 className="text-2xl font-semibold [overflow-wrap:anywhere]">{person.fullName}</h1>
              {names.length > 0 && (
                <p className="text-sm text-archive-700">
                  {names
                    .map((n) => `${n.name}${n.kind ? ` (${n.kind.replace(/_/g, " ")})` : ""}`)
                    .join(" · ")}
                </p>
              )}
              {personLifespan(person) && (
                <p className="text-sm text-archive-700">{personLifespan(person)}</p>
              )}
            </div>
            {canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                {peopleCount > 1 && (
                  <MergeWithControl
                    treeId={treeId}
                    personId={personId}
                    personName={person.fullName}
                  />
                )}
                <Link
                  href={`/trees/${treeId}/people/${personId}/edit`}
                  className={`${buttonClass} no-underline`}
                >
                  Edit
                </Link>
              </div>
            )}
          </div>
          {facts.length > 0 && (
            <dl className="mt-5 grid gap-2 text-sm sm:grid-cols-2">
              {facts.map((fact) => (
                <div key={fact.label}>
                  <dt className="font-medium">{fact.label}</dt>
                  <dd className="text-archive-700">{fact.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {hasProvenance && (
            <p className="mt-4 border-t border-archive-100 pt-3 text-xs text-archive-700">
              {provenance.primary && <>Imported from {renderSourceRef(provenance.primary)}</>}
              {provenance.primary && provenance.merged.length > 0 && " · Also merged from "}
              {!provenance.primary && provenance.merged.length > 0 && "Merged from "}
              {provenance.merged.map((source, index) => (
                <span key={source.id}>
                  {index > 0 && ", "}
                  {renderSourceRef(source)}
                </span>
              ))}
            </p>
          )}
        </Card>
      </div>

      <Card>
        <h2 className="mb-3 text-lg font-semibold">Media</h2>
        {taggedMedia.length > 0 ? (
          <>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
              {taggedMedia.slice(0, 10).map((media) => (
                <MediaThumb
                  key={media.id}
                  treeId={treeId}
                  media={media}
                  thumbUrl={personThumbs.get(media.id)}
                />
              ))}
            </div>
            <p className="mt-3 text-xs">
              <Link
                href={`/trees/${treeId}/media?person=${personId}`}
                className="text-accent-600 hover:underline"
              >
                All media with {person.fullName} ({taggedMedia.length}) →
              </Link>
            </p>
          </>
        ) : (
          <p className="text-sm text-archive-700">
            No media tagged with {person.fullName} yet.{" "}
            <Link href={`/trees/${treeId}/media`} className="text-accent-600 hover:underline">
              Go to the media library
            </Link>{" "}
            to upload and tag.
          </p>
        )}
      </Card>

      {person.biography && (
        <Card>
          <h2 className="mb-2 text-lg font-semibold">Biography</h2>
          <p className="text-sm leading-relaxed whitespace-pre-line text-archive-700">
            {person.biography}
          </p>
        </Card>
      )}

      <Card>
        <h2 className="mb-4 text-lg font-semibold">Relationships</h2>
        <div className="space-y-5">
          <RelationGroup
            title="Parents"
            treeId={treeId}
            personId={personId}
            related={graph.parents}
            canEdit={canEdit}
          />
          <RelationGroup
            title="Partners"
            treeId={treeId}
            personId={personId}
            related={graph.partners}
            canEdit={canEdit}
          />
          <RelationGroup
            title="Children"
            treeId={treeId}
            personId={personId}
            related={graph.children}
            canEdit={canEdit}
          />
          {graph.siblings.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-semibold text-archive-700">Siblings</h3>
              <ul className="space-y-2">
                {graph.siblings.map((sibling) => (
                  <li key={sibling.id} className="flex items-center gap-3">
                    <PersonAvatar name={sibling.fullName} />
                    <Link
                      href={`/trees/${treeId}/people/${sibling.id}`}
                      className="font-medium hover:text-accent-600"
                    >
                      {sibling.fullName}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {graph.parents.length + graph.partners.length + graph.children.length === 0 &&
            graph.siblings.length === 0 && (
              <p className="text-sm text-archive-700">No relationships yet.</p>
            )}
        </div>

        {canEdit && (
          <div className="mt-6 space-y-3">
            <AddRelationshipForm
              treeId={treeId}
              personId={personId}
              direction="parent"
              label="Add parent"
              types={PARENT_RELATIONSHIP_TYPES}
            />
            <AddRelationshipForm
              treeId={treeId}
              personId={personId}
              direction="partner"
              label="Add spouse / partner"
              types={PARTNER_RELATIONSHIP_TYPES}
            />
            <AddRelationshipForm
              treeId={treeId}
              personId={personId}
              direction="child"
              label="Add child"
              types={PARENT_RELATIONSHIP_TYPES}
            />
            {peopleCount <= 1 && (
              <p className="text-xs text-archive-700">
                Add more people to the archive to connect them here.
              </p>
            )}
          </div>
        )}
      </Card>

      {isMember && !canEdit && (
        <SuggestForm
          treeId={treeId}
          targetType="person"
          targetId={personId}
          targetLabel={person.fullName}
          returnTo={`/trees/${treeId}/people/${personId}`}
        />
      )}

      {person.notes && (
        <Card>
          <h2 className="mb-2 text-lg font-semibold">Notes</h2>
          <p className="text-sm leading-relaxed whitespace-pre-line text-archive-700">
            {person.notes}
          </p>
        </Card>
      )}
    </div>
  );
}

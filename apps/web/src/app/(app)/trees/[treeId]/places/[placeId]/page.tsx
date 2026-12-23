import { requireTreeRole } from "@familyarchive/auth";
import { treeRoleAtLeast } from "@familyarchive/shared";
import Link from "next/link";
import { notFound } from "next/navigation";

import {
  buttonClass,
  Card,
  dangerButtonClass,
  disclosureBodyClass,
  disclosureClass,
  disclosureSummaryClass,
  Field,
  FormError,
  inputClass,
  subtleButtonClass,
} from "@/components/form";
import { MediaThumb } from "@/components/media-thumb";
import { PersonAvatar } from "@/components/person-summary";
import { Alert, Badge, PageHeader } from "@/components/ui";
import { thumbUrls } from "@/lib/media";
import { personLifespan } from "@/lib/people";
import { getPlaceDetail, listAllPlaces, placesUrl } from "@/lib/places";

import { deletePlaceAction, mergePlaceAction, renamePlaceAction } from "../actions";

/** Detail page for one place: linked people, media, and editor+ rename/merge/delete. */
export default async function PlaceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ treeId: string; placeId: string }>;
  searchParams: Promise<{ saved?: string; merged?: string; error?: string }>;
}) {
  const { treeId, placeId } = await params;
  const { role } = await requireTreeRole(treeId, "viewer");
  const { saved, merged, error } = await searchParams;

  const detail = await getPlaceDetail(treeId, placeId);
  if (!detail) notFound();

  const canEdit = treeRoleAtLeast(role, "editor");
  const [thumbs, mergeTargets] = await Promise.all([
    thumbUrls(
      treeId,
      detail.media.map((m) => m.id),
    ),
    canEdit ? listAllPlaces(treeId, placeId) : [],
  ]);

  const isUnused = detail.people.length === 0 && detail.totalMedia === 0;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <Link href={placesUrl(treeId)} className="text-sm text-accent-600 hover:underline">
          ← All places
        </Link>
      </div>

      <PageHeader
        title={`📍 ${detail.place.displayName}`}
        description={
          <>
            {detail.place.notes && <p className="whitespace-pre-line">{detail.place.notes}</p>}
            {detail.place.rawImported && detail.place.rawImported !== detail.place.displayName && (
              <p className="mt-1 text-xs text-archive-700">
                Imported as: {detail.place.rawImported}
              </p>
            )}
          </>
        }
      />

      <FormError message={error} />
      {saved && <Alert tone="success">Place updated.</Alert>}
      {merged && (
        <Alert tone="success">Places merged — all linked people and media now point here.</Alert>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">People ({detail.people.length})</h2>
        {detail.people.length === 0 ? (
          <Card>
            <p className="text-sm text-archive-700">No people have a birth or death place here.</p>
          </Card>
        ) : (
          <ul className="divide-y divide-archive-100 rounded-xl border border-archive-100 bg-surface shadow-sm">
            {detail.people.map(({ person, bornHere, diedHere }) => (
              <li key={person.id}>
                <Link
                  href={`/trees/${treeId}/people/${person.id}`}
                  className="flex flex-wrap items-center gap-3 px-4 py-3 no-underline hover:bg-archive-50"
                >
                  <PersonAvatar name={person.fullName} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-archive-900">{person.fullName}</div>
                    {personLifespan(person) && (
                      <div className="text-sm text-archive-700">{personLifespan(person)}</div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {bornHere && <Badge tone="neutral">Born</Badge>}
                    {diedHere && <Badge tone="neutral">Died</Badge>}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Media ({detail.totalMedia})</h2>
          {detail.totalMedia > 0 && (
            <Link
              href={`/trees/${treeId}/media?place=${placeId}`}
              className="text-sm text-accent-600 hover:underline"
            >
              Open in Media library →
            </Link>
          )}
        </div>
        {detail.media.length === 0 ? (
          <Card>
            <p className="text-sm text-archive-700">No media items are linked to this place.</p>
          </Card>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {detail.media.map((media) => (
              <MediaThumb
                key={media.id}
                treeId={treeId}
                media={media}
                thumbUrl={thumbs.get(media.id)}
              />
            ))}
          </div>
        )}
      </section>

      {canEdit && (
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">Manage place</h2>
          <Card>
            <form action={renamePlaceAction} className="space-y-4">
              <input type="hidden" name="treeId" value={treeId} />
              <input type="hidden" name="placeId" value={placeId} />
              <Field label="Display name">
                <input
                  name="displayName"
                  required
                  maxLength={300}
                  defaultValue={detail.place.displayName}
                  className={inputClass}
                />
              </Field>
              <Field label="Notes (optional)">
                <textarea
                  name="notes"
                  rows={3}
                  maxLength={5000}
                  defaultValue={detail.place.notes ?? ""}
                  placeholder="Historical name, county, or notes about this location"
                  className={inputClass}
                />
              </Field>
              <button type="submit" className={buttonClass}>
                Save place
              </button>
            </form>
          </Card>

          {mergeTargets.length > 0 && (
            <details className={disclosureClass}>
              <summary className={disclosureSummaryClass}>Merge into another place…</summary>
              <form action={mergePlaceAction} className={disclosureBodyClass}>
                <input type="hidden" name="treeId" value={treeId} />
                <input type="hidden" name="placeId" value={placeId} />
                <p className="text-sm text-archive-700">
                  Moves every person and media item linked to{" "}
                  <strong>{detail.place.displayName}</strong> onto the destination place, then
                  removes this duplicate entry.
                </p>
                <Field label="Destination place">
                  <select name="targetPlaceId" required defaultValue="" className={inputClass}>
                    <option value="" disabled>
                      Choose a place…
                    </option>
                    {mergeTargets.map((target) => (
                      <option key={target.id} value={target.id}>
                        {target.displayName}
                      </option>
                    ))}
                  </select>
                </Field>
                <button type="submit" className={subtleButtonClass}>
                  Merge places
                </button>
              </form>
            </details>
          )}

          {isUnused && (
            <form action={deletePlaceAction}>
              <input type="hidden" name="treeId" value={treeId} />
              <input type="hidden" name="placeId" value={placeId} />
              <button type="submit" className={dangerButtonClass}>
                Delete unused place
              </button>
            </form>
          )}
        </section>
      )}
    </div>
  );
}

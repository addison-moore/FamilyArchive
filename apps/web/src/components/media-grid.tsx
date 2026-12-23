"use client";

import { MEDIA_TYPE_LABELS, type MediaType, type ProcessingStatus } from "@familyarchive/shared";
import Link from "next/link";
import { useState, type MouseEvent } from "react";

import {
  bulkAddMediaTagAction,
  bulkAddMediaToCollectionAction,
  bulkDeleteMediaAction,
} from "@/app/(app)/trees/[treeId]/media/actions";
import { dangerButtonClass, inputClass, subtleButtonClass } from "@/components/form";
import { Badge } from "@/components/ui";

const TYPE_ICONS: Record<string, string> = {
  video: "🎞",
  audio: "🎙",
  pdf: "📄",
  document: "📜",
  photo: "🖼",
};

export interface MediaGridItem {
  id: string;
  label: string;
  mediaType: MediaType;
  processingStatus: ProcessingStatus;
  imageSrc: string | null;
}

function TileBody({ item }: { item: MediaGridItem }) {
  return (
    <>
      <div className="relative flex aspect-square items-center justify-center overflow-hidden bg-archive-100/50">
        {item.imageSrc ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.imageSrc}
            alt={item.label}
            loading="lazy"
            className="h-full w-full object-cover transition-transform group-hover:scale-[1.02]"
          />
        ) : (
          <div className="text-center">
            <div className="text-4xl">{TYPE_ICONS[item.mediaType] ?? "📁"}</div>
            <div className="mt-1 text-xs text-archive-700">{MEDIA_TYPE_LABELS[item.mediaType]}</div>
          </div>
        )}
        {item.processingStatus !== "processed" && (
          <Badge
            tone={item.processingStatus === "failed" ? "danger" : "neutral"}
            className="absolute right-1.5 bottom-1.5"
          >
            {item.processingStatus === "failed" ? "Failed" : "Preparing…"}
          </Badge>
        )}
      </div>
      <div className="truncate px-2.5 py-2 text-left text-xs text-archive-700">{item.label}</div>
    </>
  );
}

/**
 * Media grid with optional multi-select bulk actions (contributor+: tag and
 * add to collection; editor+: move to Trash). Viewers see a plain link grid.
 */
export function MediaGrid({
  treeId,
  items,
  canSelect,
  canDelete,
  collections,
  returnQuery,
}: {
  treeId: string;
  items: MediaGridItem[];
  canSelect: boolean;
  canDelete: boolean;
  collections: { id: string; name: string }[];
  returnQuery: string;
}) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [lastIndex, setLastIndex] = useState<number | null>(null);

  const visibleIds = new Set(items.map((item) => item.id));
  const selectedIds = [...selected].filter((id) => visibleIds.has(id));
  const selectedCount = selectedIds.length;
  const allSelected = items.length > 0 && selectedCount === items.length;

  const toggleItem = (index: number, event: MouseEvent<HTMLButtonElement>) => {
    const id = items[index]?.id;
    if (!id) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (event.shiftKey && lastIndex !== null && lastIndex !== index) {
        const start = Math.min(lastIndex, index);
        const end = Math.max(lastIndex, index);
        const shouldSelect = !prev.has(id);
        for (let i = start; i <= end; i++) {
          const itemId = items[i]?.id;
          if (!itemId) continue;
          if (shouldSelect) next.add(itemId);
          else next.delete(itemId);
        }
      } else if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
    setLastIndex(index);
  };

  const exitSelection = () => {
    setSelecting(false);
    setSelected(new Set());
    setLastIndex(null);
  };

  const selectAllOnPage = () => {
    setSelected(new Set(items.map((item) => item.id)));
  };

  const hiddenSelectionFields = (
    <>
      <input type="hidden" name="treeId" value={treeId} />
      <input type="hidden" name="returnQuery" value={returnQuery} />
      {selectedIds.map((id) => (
        <input key={id} type="hidden" name="mediaId" value={id} />
      ))}
    </>
  );

  return (
    <div>
      {canSelect && items.length > 0 && (
        <div className="mb-4">
          {!selecting ? (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setSelecting(true)}
                className={subtleButtonClass}
              >
                Select
              </button>
            </div>
          ) : (
            <div
              role="region"
              aria-label="Bulk media actions"
              className="space-y-3 rounded-xl border border-archive-200 bg-surface p-3 shadow-sm sm:p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-archive-900">
                  {selectedCount} selected
                </span>
                <span className="hidden text-xs text-archive-700 sm:inline">
                  Click items to select (Shift-click for a range).
                </span>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                  {!allSelected && (
                    <button type="button" onClick={selectAllOnPage} className={subtleButtonClass}>
                      Select all on page
                    </button>
                  )}
                  {selectedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelected(new Set());
                        setLastIndex(null);
                      }}
                      className={subtleButtonClass}
                    >
                      Clear
                    </button>
                  )}
                  <button type="button" onClick={exitSelection} className={subtleButtonClass}>
                    Done
                  </button>
                </div>
              </div>

              {selectedCount > 0 && (
                <div className="flex flex-wrap items-center gap-3 border-t border-archive-100 pt-3">
                  <form
                    action={bulkAddMediaTagAction}
                    className="flex flex-wrap items-center gap-2"
                  >
                    {hiddenSelectionFields}
                    <input
                      name="name"
                      required
                      maxLength={100}
                      placeholder="Tag name"
                      aria-label="Tag name for selected media"
                      className={`${inputClass} w-40 sm:w-44`}
                    />
                    <button type="submit" className={subtleButtonClass}>
                      Add tag
                    </button>
                  </form>

                  {collections.length > 0 && (
                    <form
                      action={bulkAddMediaToCollectionAction}
                      className="flex flex-wrap items-center gap-2"
                    >
                      {hiddenSelectionFields}
                      <select
                        name="collectionId"
                        required
                        aria-label="Collection for selected media"
                        defaultValue=""
                        className={`${inputClass} w-44 sm:w-48`}
                      >
                        <option value="" disabled>
                          Add to collection…
                        </option>
                        {collections.map((collection) => (
                          <option key={collection.id} value={collection.id}>
                            {collection.name}
                          </option>
                        ))}
                      </select>
                      <button type="submit" className={subtleButtonClass}>
                        Add
                      </button>
                    </form>
                  )}

                  {canDelete && (
                    <form action={bulkDeleteMediaAction} className="sm:ml-auto">
                      {hiddenSelectionFields}
                      <button type="submit" className={dangerButtonClass}>
                        Move to Trash
                      </button>
                    </form>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
        {items.map((item, index) => {
          if (!selecting) {
            return (
              <Link
                key={item.id}
                href={`/trees/${treeId}/media/${item.id}`}
                className="group block overflow-hidden rounded-lg border border-archive-100 bg-surface shadow-sm hover:shadow-md"
              >
                <TileBody item={item} />
              </Link>
            );
          }

          const isSelected = selected.has(item.id);
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={isSelected}
              aria-label={`${isSelected ? "Deselect" : "Select"} ${item.label}`}
              onClick={(event) => toggleItem(index, event)}
              className={`group relative block w-full cursor-pointer overflow-hidden rounded-lg border bg-surface text-left shadow-sm transition-shadow hover:shadow-md ${
                isSelected ? "border-accent-700 ring-2 ring-accent-700" : "border-archive-100"
              }`}
            >
              <span
                aria-hidden="true"
                className={`absolute top-2 left-2 z-10 flex size-6 items-center justify-center rounded border text-xs font-bold shadow-sm ${
                  isSelected
                    ? "border-accent-700 bg-accent-700 text-white"
                    : "border-archive-200 bg-surface/90 text-transparent"
                }`}
              >
                ✓
              </span>
              <TileBody item={item} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

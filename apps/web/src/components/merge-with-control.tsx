"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Dropdown } from "@/components/dropdown";
import { buttonClass, popoverPanelClass, subtleButtonClass } from "@/components/form";
import { PersonPicker } from "@/components/person-picker";
import type { PersonChoice } from "@/lib/people";

/**
 * Manual merge entry point on a person's profile. Lets an editor pick any
 * other person in the archive — including records with different spellings
 * that automatic duplicate detection skips — and jump to the side-by-side
 * compare & merge screen.
 */
export function MergeWithControl({
  treeId,
  personId,
  personName,
}: {
  treeId: string;
  personId: string;
  personName: string;
}) {
  const router = useRouter();
  const [chosen, setChosen] = useState<PersonChoice | null>(null);

  return (
    <Dropdown
      className="sm:relative"
      summaryClassName={`${subtleButtonClass} block cursor-pointer list-none`}
      summary="Merge with…"
    >
      <div
        className={`${popoverPanelClass} absolute right-4 left-4 mt-2 space-y-3 text-left sm:right-0 sm:left-auto sm:w-80`}
      >
        <p className="text-xs text-archive-700">
          Pick another record for {personName} to compare them side by side before merging.
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!chosen) return;
            router.push(
              `/trees/${treeId}/people/${personId}/merge/${encodeURIComponent(chosen.id)}`,
            );
          }}
          className="space-y-3"
        >
          <PersonPicker
            treeId={treeId}
            label="Person to merge with"
            placeholder="Search by name…"
            required
            excludeIds={[personId]}
            onChange={setChosen}
          />
          <button type="submit" className={`${buttonClass} w-full`}>
            Compare &amp; merge
          </button>
        </form>
      </div>
    </Dropdown>
  );
}

import { getDb, people } from "@familyarchive/db";
import { and, eq, isNull } from "drizzle-orm";

import { PERSON_OPTION_COLUMNS, type PersonOption } from "@/lib/people";

/**
 * Simple duplicate heuristic: same normalized full name, and birth
 * years within 2 of each other or unknown on either side. Non-blocking —
 * surfaced as warnings and a review page, from which an editor can merge the
 * pair manually.
 */

export interface DuplicatePerson extends PersonOption {
  sourceId: string | null;
}

export interface DuplicatePair {
  a: DuplicatePerson;
  b: DuplicatePerson;
}

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/\s+/g, " ").trim();
}

function birthYearsCompatible(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return true;
  return Math.abs(a - b) <= 2;
}

const DUPLICATE_COLUMNS = {
  ...PERSON_OPTION_COLUMNS,
  sourceId: people.sourceId,
};

const peopleInTree = (treeId: string) =>
  getDb()
    .select(DUPLICATE_COLUMNS)
    .from(people)
    .where(and(eq(people.treeId, treeId), isNull(people.deletedAt)));

/** Pure pair-finder over a list of people; deterministic order for stable pagination. */
export function findDuplicatePairsFromPeople<T extends PersonOption>(rows: T[]): { a: T; b: T }[] {
  const byName = new Map<string, T[]>();
  for (const person of rows) {
    const key = normalizeName(person.fullName);
    let group = byName.get(key);
    if (!group) {
      group = [];
      byName.set(key, group);
    }
    group.push(person);
  }

  const keys = [...byName.keys()].sort();
  const pairs: { a: T; b: T }[] = [];
  for (const key of keys) {
    const group = byName.get(key)!;
    if (group.length < 2) continue;
    const sorted = [...group].sort((left, right) => {
      const ly = left.birthYear ?? Number.MAX_SAFE_INTEGER;
      const ry = right.birthYear ?? Number.MAX_SAFE_INTEGER;
      if (ly !== ry) return ly - ry;
      return left.id.localeCompare(right.id);
    });
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        if (birthYearsCompatible(sorted[i]!.birthYear, sorted[j]!.birthYear)) {
          pairs.push({ a: sorted[i]!, b: sorted[j]! });
        }
      }
    }
  }
  return pairs;
}

/** All potential duplicate pairs within a tree. */
export async function findDuplicatePairs(treeId: string): Promise<DuplicatePair[]> {
  const rows = await peopleInTree(treeId);
  return findDuplicatePairsFromPeople(rows);
}

/** Existing people that look like the given name/birth-year (for post-create warnings). */
export async function findSimilarPeople(
  treeId: string,
  fullName: string,
  birthYear: number | null,
  excludePersonId: string,
): Promise<PersonOption[]> {
  const rows = await peopleInTree(treeId);
  const target = normalizeName(fullName);
  return rows.filter(
    (person) =>
      person.id !== excludePersonId &&
      normalizeName(person.fullName) === target &&
      birthYearsCompatible(person.birthYear, birthYear),
  );
}

import { describe, expect, it } from "vitest";

import { findDuplicatePairsFromPeople } from "./duplicates";
import type { PersonOption } from "./people";

function person(
  id: string,
  fullName: string,
  birthYear: number | null = null,
): PersonOption & { sourceId: string | null } {
  return {
    id,
    fullName,
    birthYear,
    birthMonth: null,
    birthDay: null,
    birthApprox: false,
    deathYear: null,
    deathMonth: null,
    deathDay: null,
    deathApprox: false,
    sourceId: null,
  };
}

describe("findDuplicatePairsFromPeople", () => {
  it("matches normalized names with birth years within 2 years or unknown", () => {
    const pairs = findDuplicatePairsFromPeople([
      person("2", "  Jane   Doe ", 1902),
      person("1", "jane doe", 1900),
      person("3", "Jane Doe", null),
    ]);
    expect(pairs.map((p) => [p.a.id, p.b.id])).toEqual([
      ["1", "2"],
      ["1", "3"],
      ["2", "3"],
    ]);
  });

  it("excludes same-name people born more than 2 years apart", () => {
    const pairs = findDuplicatePairsFromPeople([
      person("father", "William Hartwell", 1870),
      person("son", "William Hartwell", 1898),
    ]);
    expect(pairs).toEqual([]);
  });

  it("orders pairs deterministically by name, birth year, and id", () => {
    const pairs = findDuplicatePairsFromPeople([
      person("b2", "Zara Finch", 1920),
      person("b1", "Zara Finch", 1920),
      person("a2", "Arthur Bell", 1885),
      person("a1", "Arthur Bell", 1884),
    ]);
    expect(pairs.map((p) => [p.a.id, p.b.id])).toEqual([
      ["a1", "a2"],
      ["b1", "b2"],
    ]);
  });

  it("ignores distinct names and singletons", () => {
    const pairs = findDuplicatePairsFromPeople([
      person("1", "Bill Hartwell", 1901),
      person("2", "William Hartwell", 1901),
    ]);
    expect(pairs).toEqual([]);
  });
});

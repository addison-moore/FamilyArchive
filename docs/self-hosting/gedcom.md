# GEDCOM Import and Export

FamilyArchive can import and export GEDCOM 5.5 / 5.5.1 files so your family data
is never locked in.

## Import

**My archives → Import GEDCOM.** Choose the destination:

- **An existing archive** (you must be an admin of it): the file's people and
  relationships join the archive's shared graph, the import is recorded as a
  [source](../concepts.md), and likely duplicates are flagged for
  **Compare & merge** review — the recommended way to combine overlapping
  research from several relatives.
- **A new archive** (requires archive-creation permission): a separate, isolated
  archive is created from the file.

What is imported:

| GEDCOM                       | FamilyArchive                                    |
| ---------------------------- | ------------------------------------------------ |
| `INDI` `NAME` (first)        | Person full name (surname slashes removed)       |
| Additional `NAME` lines      | Alternate names                                  |
| `SEX`                        | Gender (`M`/`F`; everything else → unknown)      |
| `BIRT`/`DEAT` `DATE`         | Date parts; `ABT`/`EST`/`CAL` → approximate;     |
|                              | `BEF`/`AFT`/`BET` → first year, approximate      |
| `BIRT`/`DEAT` `PLAC`         | Place records (raw value preserved)              |
| `NOTE` (inline or record)    | Person notes                                     |
| `FAM` `HUSB`/`WIFE` + `CHIL` | Parent relationships (biological by default)     |
| Child `FAMC` `PEDI adopted`  | Adoptive parent relationship (`foster` → foster) |
| `FAM` with `MARR` / `DIV`    | Spouse / divorced-spouse relationship            |
| `FAM` without `MARR`         | Partner relationship                             |

Everything else — sources, events beyond birth/death, vendor extensions — is
**preserved verbatim** in each person's `metadata.gedcom.raw` (and the file
header on the source record), so nothing is lost even though it isn't displayed.

Media files referenced by the GEDCOM are not imported (v1).

After import, admins can inspect the import history — file, date, importer,
counts, and any recorded warnings — under **Archive settings → Imports** (also
linked directly from the post-import warning banner). Each imported person's
profile shows which file they came from.

To reconcile overlapping imports, review **People → Duplicates** (also linked
from the post-import banner): people with the same name and compatible birth
years. To merge two records whose names differ (for example, a nickname vs a
full name), open either person's profile and choose **Merge with…**.
FamilyArchive v1 warns but never merges automatically.

Large imports (hundreds or thousands of people, common with Ancestry.com
exports) stay readable on the tree canvas: trees over ~60 people open showing
three generations around your starting person, with "▲ 12"-style chips marking
collapsed branches. Click a chip to reveal the next generation of that line,
hover a person to collapse a branch, or use **Expand all** / **Reset view** in
the canvas footer.

## Export

**Archive settings → GEDCOM export**, or `GET /api/trees/<archive-id>/gedcom`
as any member of the archive (or anyone, if the archive is public). The export contains people (names, gender,
birth/death dates and places, notes + biography as `NOTE`s), reconstructed `FAM`
records with `MARR`/`DIV` from relationship types, and `PEDI adopted`/`foster`
for adoptive/foster children. Media is not included.

Known limits (v1):

- Export regenerates from structured data; raw imported records are not
  re-emitted.
- GEDCOM 5.5.1 `HUSB`/`WIFE` roles are assigned by gender; for same-sex or
  unknown-gender couples the parents fill the two positions in order.
- Relationship dates (marriage/divorce dates) are not tracked in v1, so `MARR`
  is exported without a date.
- Surnames are inferred as the last word of the full name when exporting
  `NAME` lines.

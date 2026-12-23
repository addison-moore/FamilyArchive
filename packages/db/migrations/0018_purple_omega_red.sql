UPDATE "places"
SET "display_name" = btrim("display_name")
WHERE "display_name" <> btrim("display_name");
--> statement-breakpoint
WITH ranked AS (
  SELECT
    id,
    first_value(id) OVER (
      PARTITION BY tree_id, lower(display_name)
      ORDER BY created_at ASC, id ASC
    ) AS survivor_id
  FROM "places"
),
dups AS (
  SELECT id, survivor_id FROM ranked WHERE id <> survivor_id
)
UPDATE "people" p
SET "birth_place_id" = d.survivor_id
FROM dups d
WHERE p."birth_place_id" = d.id;
--> statement-breakpoint
WITH ranked AS (
  SELECT
    id,
    first_value(id) OVER (
      PARTITION BY tree_id, lower(display_name)
      ORDER BY created_at ASC, id ASC
    ) AS survivor_id
  FROM "places"
),
dups AS (
  SELECT id, survivor_id FROM ranked WHERE id <> survivor_id
)
UPDATE "people" p
SET "death_place_id" = d.survivor_id
FROM dups d
WHERE p."death_place_id" = d.id;
--> statement-breakpoint
WITH ranked AS (
  SELECT
    id,
    first_value(id) OVER (
      PARTITION BY tree_id, lower(display_name)
      ORDER BY created_at ASC, id ASC
    ) AS survivor_id
  FROM "places"
),
dups AS (
  SELECT id, survivor_id FROM ranked WHERE id <> survivor_id
)
UPDATE "media_items" m
SET "place_id" = d.survivor_id
FROM dups d
WHERE m."place_id" = d.id;
--> statement-breakpoint
WITH ranked AS (
  SELECT
    id,
    first_value(id) OVER (
      PARTITION BY tree_id, lower(display_name)
      ORDER BY created_at ASC, id ASC
    ) AS survivor_id
  FROM "places"
),
dups AS (
  SELECT id FROM ranked WHERE id <> survivor_id
)
DELETE FROM "places" p
USING dups d
WHERE p.id = d.id;
--> statement-breakpoint
CREATE UNIQUE INDEX "places_tree_name_unique" ON "places" USING btree ("tree_id",lower("display_name"));

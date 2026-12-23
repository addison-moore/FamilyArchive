import type { TreeRole } from "@familyarchive/shared";
import { boolean, integer, jsonb, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core";

import { users } from "./auth";

/**
 * Trees, memberships, and invites. Trees are fully isolated;
 * every domain table references trees.id and every query must filter by it.
 */

export const trees = pgTable("trees", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text("name").notNull(),
  description: text("description"),
  /** Public read-only mode — explicit admin opt-in; private by default. */
  isPublic: boolean("is_public").notNull().default(false),
  /** Search-engine indexing opt-in for public archives. */
  allowIndexing: boolean("allow_indexing").notNull().default(false),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
});

export const treeMemberships = pgTable(
  "tree_memberships",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    treeId: text("tree_id")
      .notNull()
      .references(() => trees.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<TreeRole>().notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
  },
  (table) => [unique("tree_memberships_tree_user_unique").on(table.treeId, table.userId)],
);

export const invites = pgTable("invites", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  treeId: text("tree_id")
    .notNull()
    .references(() => trees.id, { onDelete: "cascade" }),
  /** Role granted on acceptance; invites are tree- and role-scoped. */
  role: text("role").$type<TreeRole>().notNull(),
  /** URL token. Multi-use until expiry/revocation unless `maxUses` caps acceptances. */
  token: text("token").notNull().unique(),
  /** Address the invite was emailed to, if email delivery was used. */
  email: text("email"),
  /** Optional acceptance cap (e.g. 1 for a single-use link); null = unlimited until expiry. */
  maxUses: integer("max_uses"),
  /** Number of members who have accepted this invite. */
  usedCount: integer("used_count").notNull().default(0),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  expiresAt: timestamp("expires_at", { mode: "date" }).notNull(),
  revokedAt: timestamp("revoked_at", { mode: "date" }),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
});

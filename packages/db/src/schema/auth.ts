import type { GlobalRole } from "@familyarchive/shared";
import { pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * User accounts and one-time verification tokens (password resets).
 * Sessions are JWT-backed (Auth.js Credentials provider); tree-scoped tables
 * (trees, memberships, invites) live in trees.ts.
 */

export const users = pgTable("users", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text("name"),
  email: text("email").unique().notNull(),
  passwordHash: text("password_hash"),
  /** Instance-level role; the first registered user becomes "owner". */
  role: text("role").$type<GlobalRole>().notNull().default("user"),
  /** UI theme preference ("light" | "dark"); light by default. */
  theme: text("theme").notNull().default("light"),
  /**
   * Preferred landing tree. Plain column, no FK: a circular
   * users↔trees reference isn't worth it — access is re-checked on every
   * redirect, so a stale value just falls back to the tree list.
   */
  defaultTreeId: text("default_tree_id"),
  createdAt: timestamp("created_at", { mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { mode: "date" }).notNull().defaultNow(),
});

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { mode: "date" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.identifier, table.token] })],
);

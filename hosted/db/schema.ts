import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const teamUsage = sqliteTable("team_usage", {
  day: text("day").notNull(),
  account: text("account").notNull(),
  requests: integer("requests").notNull(),
}, (table) => [primaryKey({columns: [table.day, table.account]})]);

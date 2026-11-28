import { pgTable, text, serial, timestamp, integer, boolean, varchar, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./auth";

export const booksTable = pgTable("books", {
  id: serial("id").primaryKey(),
  ownerId: varchar("owner_id").notNull().references(() => usersTable.id),
  title: text("title").notNull(),
  author: text("author"),
  description: text("description"),
  totalChapters: integer("total_chapters").notNull().default(0),
  totalWords: integer("total_words").notNull().default(0),
  tags: text("tags").array().notNull().default([]),
  isFavorite: boolean("is_favorite").notNull().default(false),
  coverImage: text("cover_image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
}, (table) => ({
  ownerIdIdx: index("books_owner_id_idx").on(table.ownerId),
}));

export const insertBookSchema = createInsertSchema(booksTable).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertBook = z.infer<typeof insertBookSchema>;
export type Book = typeof booksTable.$inferSelect;

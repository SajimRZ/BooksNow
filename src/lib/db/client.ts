import "server-only";
import { randomUUID } from "node:crypto";
import type { Activity, Book, Copy, Fine, Hold, Library, Loan, Membership, Notification, Review, SupportIssue, SupportMessage, User } from "./schema";
import type { StoredDoc } from "./schema";
import { encryptExistingUserFields, protectUserCollection } from "@/lib/user-encryption";
import { hashExistingPasswords } from "@/lib/password-hash";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import {
  createDocumentCollections,
  createMemoryStore,
  DocumentCollection,
  type DatabaseClient,
} from "./supabase-store";

export type DB = {
  client: DatabaseClient;
  libraries: DocumentCollection<StoredDoc<Library>>;
  users: DocumentCollection<StoredDoc<User>>;
  memberships: DocumentCollection<StoredDoc<Membership>>;
  books: DocumentCollection<StoredDoc<Book>>;
  copies: DocumentCollection<StoredDoc<Copy>>;
  loans: DocumentCollection<StoredDoc<Loan>>;
  holds: DocumentCollection<StoredDoc<Hold>>;
  fines: DocumentCollection<StoredDoc<Fine>>;
  notifications: DocumentCollection<StoredDoc<Notification>>;
  reviews: DocumentCollection<StoredDoc<Review>>;
  supportIssues: DocumentCollection<StoredDoc<SupportIssue>>;
  supportMessages: DocumentCollection<StoredDoc<SupportMessage>>;
  activity: DocumentCollection<StoredDoc<Activity>>;
};

export function newId(): string {
  return randomUUID();
}

function wrapStore(store: ReturnType<typeof createMemoryStore>, client: DatabaseClient, protectUserFields: boolean): DB {
  const users = new DocumentCollection<StoredDoc<User>>("users", store);
  return {
    client,
    libraries: new DocumentCollection("libraries", store),
    users: protectUserFields ? protectUserCollection(users) : users,
    memberships: new DocumentCollection("memberships", store),
    books: new DocumentCollection("books", store),
    copies: new DocumentCollection("copies", store),
    loans: new DocumentCollection("loans", store),
    holds: new DocumentCollection("holds", store),
    fines: new DocumentCollection("fines", store),
    notifications: new DocumentCollection("notifications", store),
    reviews: new DocumentCollection("reviews", store),
    supportIssues: new DocumentCollection("supportIssues", store),
    supportMessages: new DocumentCollection("supportMessages", store),
    activity: new DocumentCollection("activity", store),
  };
}

export function createMemoryDb(): DB {
  return wrapStore(createMemoryStore(), null, false);
}

async function createDb(): Promise<DB> {
  const supabase = createServerSupabaseClient();
  const { store } = createDocumentCollections(supabase);
  const rawUsers = new DocumentCollection<StoredDoc<User>>("users", store);
  await encryptExistingUserFields(rawUsers);
  await hashExistingPasswords(rawUsers);
  const db = wrapStore(store, supabase, true);

  const { seedIfEmpty } = await import("./seed");
  await seedIfEmpty(db);
  return db;
}

// Bump when the DB shape changes so hot reload cannot reuse an older global instance.
const DB_CACHE_VERSION = 2;
const globalForDb = globalThis as unknown as {
  __libraryDb?: Promise<DB>;
  __libraryDbCacheVersion?: number;
};

if (globalForDb.__libraryDbCacheVersion !== DB_CACHE_VERSION) {
  globalForDb.__libraryDb = undefined;
  globalForDb.__libraryDbCacheVersion = DB_CACHE_VERSION;
}

export function getDb(): Promise<DB> {
  if (!globalForDb.__libraryDb) {
    globalForDb.__libraryDb = createDb().catch((err) => {
      globalForDb.__libraryDb = undefined;
      throw err;
    });
  }
  return globalForDb.__libraryDb;
}

export * as schema from "./schema";

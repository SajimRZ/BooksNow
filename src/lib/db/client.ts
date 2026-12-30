import { randomUUID } from "node:crypto";
import { MongoClient, type Collection, type Db } from "mongodb";
import { encryptExistingUserFields, protectUserCollection } from "@/lib/user-encryption";
import type {
  Activity,
  Book,
  Copy,
  Fine,
  Hold,
  Library,
  Loan,
  Membership,
  MongoDoc,
  Notification,
  Review,
  User,
} from "./schema";

export type DB = {
  db: Db;
  client: MongoClient;
  libraries: Collection<MongoDoc<Library>>;
  users: Collection<MongoDoc<User>>;
  memberships: Collection<MongoDoc<Membership>>;
  books: Collection<MongoDoc<Book>>;
  copies: Collection<MongoDoc<Copy>>;
  loans: Collection<MongoDoc<Loan>>;
  holds: Collection<MongoDoc<Hold>>;
  fines: Collection<MongoDoc<Fine>>;
  notifications: Collection<MongoDoc<Notification>>;
  reviews: Collection<MongoDoc<Review>>;
  activity: Collection<MongoDoc<Activity>>;
};

export function newId(): string {
  return randomUUID();
}

export function wrapDb(client: MongoClient, db: Db): DB {
  const users = db.collection<MongoDoc<User>>("users");
  return {
    db,
    client,
    libraries: db.collection<MongoDoc<Library>>("libraries"),
    users: protectUserCollection(users),
    memberships: db.collection<MongoDoc<Membership>>("memberships"),
    books: db.collection<MongoDoc<Book>>("books"),
    copies: db.collection<MongoDoc<Copy>>("copies"),
    loans: db.collection<MongoDoc<Loan>>("loans"),
    holds: db.collection<MongoDoc<Hold>>("holds"),
    fines: db.collection<MongoDoc<Fine>>("fines"),
    notifications: db.collection<MongoDoc<Notification>>("notifications"),
    reviews: db.collection<MongoDoc<Review>>("reviews"),
    activity: db.collection<MongoDoc<Activity>>("activity"),
  };
}

export async function ensureIndexes(db: DB) {
  await Promise.all([
    db.libraries.createIndexes([
      { key: { slug: 1 }, unique: true },
      { key: { code: 1 }, unique: true },
    ]),
    db.users.createIndexes([{ key: { email: 1 }, unique: true }]),
    db.memberships.createIndexes([
      { key: { libraryId: 1, userId: 1 }, unique: true },
      { key: { userId: 1 } },
    ]),
    db.books.createIndexes([
      { key: { libraryId: 1 } },
      { key: { libraryId: 1, title: 1 } },
      { key: { libraryId: 1, author: 1 } },
    ]),
    db.copies.createIndexes([
      { key: { barcode: 1 }, unique: true },
      { key: { bookId: 1 } },
    ]),
    db.loans.createIndexes([
      { key: { libraryId: 1 } },
      { key: { bookId: 1 } },
      { key: { copyId: 1 } },
      { key: { userId: 1 } },
      { key: { returnedAt: 1 } },
      // Guarantee a physical copy can never be on two open loans simultaneously.
      {
        key: { copyId: 1 },
        name: "loans_active_copy_unique",
        unique: true,
        partialFilterExpression: { returnedAt: null },
      },
    ]),
    db.holds.createIndexes([
      { key: { bookId: 1, status: 1 } },
      { key: { libraryId: 1 } },
    ]),
    db.fines.createIndexes([
      { key: { libraryId: 1, status: 1 } },
      { key: { userId: 1 } },
    ]),
    db.notifications.createIndexes([
      { key: { dedupeKey: 1 }, unique: true },
      { key: { userId: 1, readAt: 1 } },
    ]),
    db.reviews.createIndexes([{ key: { bookId: 1, userId: 1 }, unique: true }]),
    db.activity.createIndexes([
      { key: { createdAt: -1 } },
      { key: { libraryId: 1, createdAt: -1 } },
    ]),
  ]);
}

function resolveDbName(uri: string): string {
  if (process.env.MONGODB_DB) return process.env.MONGODB_DB;
  try {
    const pathname = new URL(uri).pathname.replace(/^\/+/, "");
    if (pathname) return decodeURIComponent(pathname);
  } catch {
    // Fall back to default below if URI uses a non-standard format.
  }
  return "library";
}

async function createDb(): Promise<DB> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is not set. Add your MongoDB connection string in .env.");
  }

  const client = new MongoClient(uri);
  await client.connect();
  const db = wrapDb(client, client.db(resolveDbName(uri)));
  await ensureIndexes(db);
  await encryptExistingUserFields(db.users);

  const { seedIfEmpty } = await import("./seed");
  await seedIfEmpty(db);
  return db;
}

const globalForDb = globalThis as unknown as { __libraryDb?: Promise<DB> };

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

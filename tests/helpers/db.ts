import { createMemoryDb, newId, type DB } from "@/lib/db/client";
import {
  LIBRARY_DEFAULTS,
  fromDoc,
  type Book,
  type Copy,
  type Hold,
  type Library,
  type Loan,
  type StoredDoc,
  type Role,
  type User,
} from "@/lib/db/schema";

const DAY = 24 * 60 * 60 * 1000;

export async function createTestDb(): Promise<DB> {
  return createMemoryDb();
}

export async function resetDb(db: DB) {
  await Promise.all([
    db.libraries.deleteMany({}),
    db.users.deleteMany({}),
    db.memberships.deleteMany({}),
    db.books.deleteMany({}),
    db.copies.deleteMany({}),
    db.loans.deleteMany({}),
    db.holds.deleteMany({}),
    db.fines.deleteMany({}),
    db.notifications.deleteMany({}),
    db.reviews.deleteMany({}),
    db.activity.deleteMany({}),
  ]);
}

let counter = 0;

/** A library with the default rules unless overridden (14 days, 5 books, $0.25/day...). */
export async function makeLibrary(db: DB, rules: Partial<Omit<Library, "id">> = {}): Promise<Library> {
  counter++;
  const doc: StoredDoc<Library> = {
    _id: newId(),
    ...LIBRARY_DEFAULTS,
    name: `Library ${counter}`,
    slug: `lib-${counter}`,
    code: `L${String.fromCharCode(65 + (counter % 26))}${counter}`.slice(0, 5),
    createdAt: new Date(),
    ...rules,
  };
  await db.libraries.insertOne(doc);
  return fromDoc(doc);
}

export async function makeUser(db: DB, libraryId: string, role: Role = "member", name?: string): Promise<User> {
  counter++;
  const now = new Date();
  const doc: StoredDoc<User> = {
    _id: newId(),
    email: `user${counter}@test.local`,
    name: name ?? `User ${counter}`,
    image: null,
    passwordHash: null,
    isDemo: false,
    lastSeenAt: null,
    createdAt: now,
  };
  await db.users.insertOne(doc);
  await db.memberships.insertOne({ _id: newId(), libraryId, userId: doc._id, role, createdAt: now });
  return fromDoc(doc);
}

export async function makeBook(db: DB, libraryId: string, copyCount = 1, title?: string): Promise<Book> {
  counter++;
  const now = new Date();
  const doc: StoredDoc<Book> = {
    _id: newId(),
    libraryId,
    title: title ?? `Book ${counter}`,
    author: "Test Author",
    isbn: null,
    genre: null,
    tags: [],
    publishedYear: null,
    publisher: null,
    pages: null,
    language: "English",
    description: null,
    coverUrl: null,
    location: null,
    createdById: null,
    createdAt: now,
    updatedAt: now,
  };
  await db.books.insertOne(doc);
  const lib = await db.libraries.findOne({ _id: libraryId });
  const copyDocs: StoredDoc<Copy>[] = [];
  for (let i = 0; i < copyCount; i++) {
    counter++;
    copyDocs.push({
      _id: newId(),
      bookId: doc._id,
      barcode: `${lib!.code}-T${counter}`,
      condition: "good",
      status: "active",
      note: null,
      acquiredAt: now,
      createdAt: now,
    });
  }
  if (copyDocs.length) await db.copies.insertMany(copyDocs);
  return fromDoc(doc);
}

/** Inserts an open loan on a free copy directly, e.g. one that is already overdue. `dueInDays` may be negative. */
export async function makeLoan(db: DB, libraryId: string, bookId: string, userId: string, dueInDays = 14): Promise<Loan> {
  const [activeCopies, busyIds] = await Promise.all([
    db.copies.find({ bookId, status: "active" }).toArray(),
    db.loans.distinct("copyId", { bookId, returnedAt: null }),
  ]);
  const busy = new Set(busyIds);
  const copy = activeCopies.find((c) => !busy.has(c._id));
  if (!copy) throw new Error("makeLoan: no free copy");
  const now = Date.now();
  const doc: StoredDoc<Loan> = {
    _id: newId(),
    libraryId,
    bookId,
    copyId: copy._id,
    userId,
    issuedById: null,
    borrowedAt: new Date(now - 20 * DAY),
    dueAt: new Date(now + dueInDays * DAY),
    returnedAt: null,
    renewals: 0,
  };
  await db.loans.insertOne(doc);
  return fromDoc(doc);
}

/** Inserts a waiting hold with an explicit timestamp so queue order is deterministic. */
export async function makeHold(db: DB, libraryId: string, bookId: string, userId: string, minutesAgo: number): Promise<Hold> {
  const doc: StoredDoc<Hold> = {
    _id: newId(),
    libraryId,
    bookId,
    userId,
    status: "waiting",
    readyAt: null,
    expiresAt: null,
    createdAt: new Date(Date.now() - minutesAgo * 60_000),
  };
  await db.holds.insertOne(doc);
  return fromDoc(doc);
}

export async function openLoans(db: DB, bookId: string): Promise<Loan[]> {
  return (await db.loans.find({ bookId, returnedAt: null }).toArray()).map((l) => fromDoc(l));
}

export { DAY };

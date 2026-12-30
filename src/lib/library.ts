import "server-only";
import { getDb, newId, type DB } from "@/lib/db/client";
import {
  fromDoc,
  isDuplicateKeyError,
  type Book,
  type Copy,
  type CopyCondition,
  type CopyStatus,
  type Fine,
  type Library,
  type Loan,
  type StoredDoc,
} from "@/lib/db/schema";
import { overdueFineCents } from "@/lib/money";
import { notify } from "@/lib/reminders";
import { AppError } from "@/lib/errors";
import { activityText, keyParam, stored, type StoredText } from "@/i18n/stored";

const DAY = 24 * 60 * 60 * 1000;

/** A rule the user broke (loan limit, overdue books, ...), with a message key for the UI. */
export class LibraryError extends AppError {}

const money = (cents: number, lib: Pick<Library, "currency">) => ({ cents, currency: lib.currency });

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Lightweight in-process mutex keyed by entity ID (complements the database's partial unique index
// on open loans so concurrent requests on the same book or library serialize cleanly).
const locks = new Map<string, Promise<unknown>>();
async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((res) => {
    release = res;
  });
  const tail = prev.then(() => gate);
  locks.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === tail) locks.delete(key);
  }
}

// ---------------------------------------------------------------------------
// Availability
// ---------------------------------------------------------------------------

export type BookListItem = {
  id: string;
  libraryId: string;
  title: string;
  author: string;
  isbn: string | null;
  genre: string | null;
  tags: string[];
  publishedYear: number | null;
  publisher: string | null;
  pages: number | null;
  language: string;
  coverUrl: string | null;
  location: string | null;
  createdAt: Date;
  totalCopies: number;
  activeLoans: number;
  readyHolds: number;
  waitingHolds: number;
  avgRating: number | null;
  reviewCount: number;
  loanCount: number;
  available: number;
};

export function withAvailability<T extends { totalCopies: number; activeLoans: number; readyHolds: number }>(b: T) {
  return { ...b, available: Math.max(0, b.totalCopies - b.activeLoans - b.readyHolds) };
}

export async function hydrateBookList(db: DB, docs: StoredDoc<Book>[]): Promise<BookListItem[]> {
  if (!docs.length) return [];
  const bookIds = docs.map((d) => d._id);
  const [copyCounts, loanStats, holdCounts, reviewStats] = await Promise.all([
    db.copies
      .aggregate<{ _id: string; n: number }>([
        { $match: { bookId: { $in: bookIds }, status: "active" } },
        { $group: { _id: "$bookId", n: { $sum: 1 } } },
      ])
      .toArray(),
    db.loans
      .aggregate<{ _id: string; total: number; active: number }>([
        { $match: { bookId: { $in: bookIds } } },
        {
          $group: {
            _id: "$bookId",
            total: { $sum: 1 },
            active: { $sum: { $cond: [{ $eq: ["$returnedAt", null] }, 1, 0] } },
          },
        },
      ])
      .toArray(),
    db.holds
      .aggregate<{ _id: { bookId: string; status: string }; n: number }>([
        { $match: { bookId: { $in: bookIds }, status: { $in: ["ready", "waiting"] } } },
        { $group: { _id: { bookId: "$bookId", status: "$status" }, n: { $sum: 1 } } },
      ])
      .toArray(),
    db.reviews
      .aggregate<{ _id: string; avg: number; count: number }>([
        { $match: { bookId: { $in: bookIds } } },
        { $group: { _id: "$bookId", avg: { $avg: "$rating" }, count: { $sum: 1 } } },
      ])
      .toArray(),
  ]);

  const copiesByBook = new Map(copyCounts.map((c) => [c._id, c.n]));
  const loansByBook = new Map(loanStats.map((l) => [l._id, l]));
  const readyByBook = new Map<string, number>();
  const waitingByBook = new Map<string, number>();
  for (const h of holdCounts) {
    if (h._id.status === "ready") readyByBook.set(h._id.bookId, h.n);
    else if (h._id.status === "waiting") waitingByBook.set(h._id.bookId, h.n);
  }
  const reviewsByBook = new Map(reviewStats.map((r) => [r._id, r]));

  return docs.map((d) => {
    const ls = loansByBook.get(d._id);
    const rv = reviewsByBook.get(d._id);
    return withAvailability({
      id: d._id,
      libraryId: d.libraryId,
      title: d.title,
      author: d.author,
      isbn: d.isbn,
      genre: d.genre,
      tags: d.tags ?? [],
      publishedYear: d.publishedYear,
      publisher: d.publisher,
      pages: d.pages,
      language: d.language,
      coverUrl: d.coverUrl,
      location: d.location,
      createdAt: d.createdAt,
      totalCopies: copiesByBook.get(d._id) ?? 0,
      activeLoans: ls?.active ?? 0,
      readyHolds: readyByBook.get(d._id) ?? 0,
      waitingHolds: waitingByBook.get(d._id) ?? 0,
      avgRating: rv ? Math.round(rv.avg * 10) / 10 : null,
      reviewCount: rv?.count ?? 0,
      loanCount: ls?.total ?? 0,
    });
  });
}

export async function getLibrary(db: DB, libraryId: string): Promise<Library> {
  const lib = fromDoc(await db.libraries.findOne({ _id: libraryId }));
  if (!lib) throw new LibraryError("errors.libraryNotFound");
  return lib;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export const SEARCH_FIELDS = ["all", "title", "author", "isbn", "genre", "tags", "publisher"] as const;
export type SearchField = (typeof SEARCH_FIELDS)[number];
export const SORTS = ["relevance", "title", "author", "newest", "year", "popular", "rating"] as const;
export type Sort = (typeof SORTS)[number];

export type BookSearch = {
  libraryId: string;
  q?: string;
  field?: SearchField;
  genre?: string;
  availableOnly?: boolean;
  yearFrom?: number;
  yearTo?: number;
  sort?: Sort;
  limit?: number;
};

export async function searchBooks(params: BookSearch): Promise<BookListItem[]> {
  const db = await getDb();
  const andFilters: Record<string, unknown>[] = [{ libraryId: params.libraryId }];
  const q = params.q?.trim();
  const field = params.field ?? "all";

  if (q) {
    // Every word must match somewhere, so "le guin earthsea" finds the right book.
    const terms = field === "isbn" ? [q.replace(/[-\s]/g, "")] : q.split(/\s+/).filter(Boolean).slice(0, 8);
    for (const term of terms) {
      const rx = new RegExp(escapeRegex(term), "i");
      if (field === "title") andFilters.push({ title: rx });
      else if (field === "author") andFilters.push({ author: rx });
      else if (field === "isbn") andFilters.push({ isbn: rx });
      else if (field === "genre") andFilters.push({ genre: rx });
      else if (field === "tags") andFilters.push({ tags: rx });
      else if (field === "publisher") andFilters.push({ publisher: rx });
      else {
        const barcodeMatches = await db.copies.distinct("bookId", { barcode: rx });
        andFilters.push({
          $or: [
            { title: rx },
            { author: rx },
            { isbn: rx },
            { genre: rx },
            { publisher: rx },
            { description: rx },
            { tags: rx },
            ...(barcodeMatches.length ? [{ _id: { $in: barcodeMatches } }] : []),
          ],
        });
      }
    }
  }
  if (params.genre) andFilters.push({ genre: params.genre });
  if (params.yearFrom) andFilters.push({ publishedYear: { $gte: params.yearFrom } });
  if (params.yearTo) andFilters.push({ publishedYear: { $lte: params.yearTo } });

  const docs = await db.books.find(andFilters.length === 1 ? andFilters[0] : { $and: andFilters }).toArray();
  let items = await hydrateBookList(db, docs);
  if (params.availableOnly) items = items.filter((b) => b.available > 0);

  const sort = params.sort ?? (q ? "relevance" : "title");
  const lowerQ = q?.toLowerCase() ?? "";
  const cmpTitle = (a: BookListItem, b: BookListItem) => a.title.localeCompare(b.title);
  items.sort((a, b) => {
    switch (sort) {
      case "relevance": {
        if (lowerQ) {
          const rank = (x: BookListItem) => {
            const t = x.title.toLowerCase();
            if (t.startsWith(lowerQ)) return 0;
            if (t.includes(lowerQ)) return 1;
            if (x.author.toLowerCase().includes(lowerQ)) return 2;
            return 3;
          };
          const diff = rank(a) - rank(b);
          if (diff !== 0) return diff;
        }
        return cmpTitle(a, b);
      }
      case "author":
        return a.author.localeCompare(b.author) || cmpTitle(a, b);
      case "newest":
        return b.createdAt.getTime() - a.createdAt.getTime();
      case "year": {
        if (a.publishedYear === null && b.publishedYear === null) return 0;
        if (a.publishedYear === null) return 1;
        if (b.publishedYear === null) return -1;
        return b.publishedYear - a.publishedYear;
      }
      case "popular":
        return b.loanCount - a.loanCount || cmpTitle(a, b);
      case "rating": {
        if (a.avgRating === null && b.avgRating === null) return cmpTitle(a, b);
        if (a.avgRating === null) return 1;
        if (b.avgRating === null) return -1;
        return b.avgRating - a.avgRating || cmpTitle(a, b);
      }
      default:
        return cmpTitle(a, b);
    }
  });
  return items.slice(0, params.limit ?? 200);
}

export async function getGenres(libraryId: string): Promise<string[]> {
  const db = await getDb();
  const genres = await db.books.distinct("genre", { libraryId, genre: { $ne: null } });
  return genres.filter((g): g is string => Boolean(g)).sort((a, b) => a.localeCompare(b));
}

// ---------------------------------------------------------------------------
// Book detail
// ---------------------------------------------------------------------------

export async function getBook(libraryId: string, id: string) {
  const db = await getDb();
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const owner = await db.books.findOne({ _id: id }, { projection: { libraryId: 1 } });
  // A book from another library is "not found": tenants never see each other's data.
  if (!owner || owner.libraryId !== libraryId) return null;
  await processHoldQueue(db, id);
  const doc = await db.books.findOne({ _id: id });
  if (!doc) return null;
  const [hydrated] = await hydrateBookList(db, [doc]);

  const [activeLoanDocs, queueDocs, reviewDocs, historyDocs, copyDocs] = await Promise.all([
    db.loans.find({ bookId: id, returnedAt: null }).sort({ dueAt: 1 }).toArray(),
    db.holds.find({ bookId: id, status: { $in: ["waiting", "ready"] } }).sort({ createdAt: 1 }).toArray(),
    db.reviews.find({ bookId: id }).sort({ createdAt: -1 }).toArray(),
    db.loans.find({ bookId: id }).sort({ borrowedAt: -1 }).limit(15).toArray(),
    db.copies.find({ bookId: id }).sort({ barcode: 1 }).toArray(),
  ]);

  queueDocs.sort((a, b) => {
    const ar = a.status === "ready" ? 0 : 1;
    const br = b.status === "ready" ? 0 : 1;
    return ar - br || a.createdAt.getTime() - b.createdAt.getTime();
  });

  const userIds = Array.from(
    new Set([
      ...activeLoanDocs.map((l) => l.userId),
      ...queueDocs.map((h) => h.userId),
      ...reviewDocs.map((r) => r.userId),
      ...historyDocs.map((l) => l.userId),
    ]),
  );
  const userDocs = userIds.length
    ? await db.users.find({ _id: { $in: userIds } }, { projection: { name: 1, email: 1 } }).toArray()
    : [];
  const userMap = new Map(userDocs.map((u) => [u._id, { id: u._id, name: u.name, email: u.email }]));
  const copyBarcode = new Map(copyDocs.map((c) => [c._id, c.barcode]));

  const activeLoans = activeLoanDocs.map((l) => ({
    ...fromDoc(l),
    user: userMap.get(l.userId) ?? { id: l.userId, name: null, email: "" },
    copy: { barcode: copyBarcode.get(l.copyId) ?? "" },
  }));
  const queue = queueDocs.map((h) => ({
    ...fromDoc(h),
    user: userMap.get(h.userId) ?? { id: h.userId, name: null, email: "" },
  }));
  const reviews = reviewDocs.map((r) => ({
    ...fromDoc(r),
    user: { id: r.userId, name: userMap.get(r.userId)?.name ?? null },
  }));
  const history = historyDocs.map((l) => ({
    ...fromDoc(l),
    user: { id: l.userId, name: userMap.get(l.userId)?.name ?? null },
    copy: { barcode: copyBarcode.get(l.copyId) ?? "" },
  }));

  const loanByCopy = new Map(activeLoans.map((l) => [l.copyId, l]));
  const copies = copyDocs.map((c) => ({ ...fromDoc(c), loan: loanByCopy.get(c._id) ?? null }));

  return {
    book: { ...hydrated, description: doc.description, updatedAt: doc.updatedAt },
    activeLoans,
    queue,
    reviews,
    history,
    copies,
  };
}

export async function getSimilarBooks(book: { id: string; libraryId: string; genre: string | null; author: string; tags: string[] }) {
  const db = await getDb();
  const docs = await db.books.find({ libraryId: book.libraryId, _id: { $ne: book.id } }).toArray();
  const tagSet = new Set(book.tags);
  const scored = docs
    .map((d) => {
      const overlap = d.tags.filter((t) => tagSet.has(t)).length;
      const score = (d.author === book.author ? 3 : 0) + (book.genre && d.genre === book.genre ? 2 : 0) + overlap;
      return { doc: d, score };
    })
    .filter((x) => x.score > 0);
  if (!scored.length) return [];
  const items = await hydrateBookList(
    db,
    scored.map((s) => s.doc),
  );
  const scoreById = new Map(scored.map((s) => [s.doc._id, s.score]));
  return items
    .map((item) => ({ ...item, score: scoreById.get(item.id) ?? 0 }))
    .sort((a, b) => b.score - a.score || b.loanCount - a.loanCount)
    .slice(0, 6);
}

// ---------------------------------------------------------------------------
// Holds queue
// ---------------------------------------------------------------------------

/**
 * Expires reservations that were not picked up in time and promotes the next
 * people in line while copies are free. Safe to call any time.
 */
export async function processHoldQueue(db: DB, bookId: string) {
  const now = new Date();
  await db.holds.updateMany(
    { bookId, status: "ready", expiresAt: { $lt: now } },
    { $set: { status: "expired" } },
  );

  const book = await db.books.findOne({ _id: bookId }, { projection: { title: 1, libraryId: 1 } });
  if (!book) return;
  const [totalCopies, activeLoans, readyHolds] = await Promise.all([
    db.copies.countDocuments({ bookId, status: "active" }),
    db.loans.countDocuments({ bookId, returnedAt: null }),
    db.holds.countDocuments({ bookId, status: "ready" }),
  ]);
  let free = totalCopies - activeLoans - readyHolds;
  if (free <= 0) return;

  const lib = await getLibrary(db, book.libraryId);
  const waiting = await db.holds
    .find({ bookId, status: "waiting" })
    .sort({ createdAt: 1 })
    .limit(free)
    .toArray();
  if (!waiting.length) return;
  const userDocs = await db.users
    .find({ _id: { $in: waiting.map((h) => h.userId) } }, { projection: { name: 1, email: 1 } })
    .toArray();
  const userMap = new Map(userDocs.map((u) => [u._id, u]));

  for (const h of waiting) {
    if (free <= 0) break;
    const expiresAt = new Date(now.getTime() + lib.holdPickupDays * DAY);
    const updated = await db.holds.findOneAndUpdate(
      { _id: h._id, status: "waiting" },
      { $set: { status: "ready", readyAt: now, expiresAt } },
    );
    if (!updated) continue;
    const u = userMap.get(h.userId);
    await db.activity.insertOne({
      _id: newId(),
      libraryId: lib.id,
      actorId: null,
      action: "hold.ready",
      bookId,
      subjectUserId: h.userId,
      ...activityText("activity.holdReady", { title: book.title, member: u?.name ?? u?.email ?? "?" }),
      createdAt: new Date(),
    });
    await notify(db, {
      userId: h.userId,
      libraryId: lib.id,
      kind: "hold_ready",
      title: stored("notify.holdReady.title", { title: book.title }),
      body: stored("notify.holdReady.body", { library: lib.name, date: expiresAt }),
      href: `/books/${bookId}`,
      dedupeKey: `hold_ready:${h._id}`,
    });
    free--;
  }
}

// ---------------------------------------------------------------------------
// Members, fines
// ---------------------------------------------------------------------------

async function membershipOf(db: DB, libraryId: string, userId: string) {
  const m = await db.memberships.findOne({ libraryId, userId });
  if (!m) return null;
  const u = await db.users.findOne({ _id: userId }, { projection: { name: 1, email: 1 } });
  if (!u) return null;
  return { role: m.role, name: u.name, email: u.email };
}

/** Sum of a member's unpaid fines at one library, in cents. */
export async function getBalance(db: DB, libraryId: string, userId: string) {
  const [res] = await db.fines
    .aggregate<{ total: number }>([
      { $match: { libraryId, userId, status: "open" } },
      { $group: { _id: null, total: { $sum: "$amountCents" } } },
    ])
    .toArray();
  return res?.total ?? 0;
}

async function chargeFine(
  db: DB,
  lib: Library,
  f: { userId: string; loanId?: string | null; amountCents: number; reason: "overdue" | "lost" | "damaged"; note?: string | null; about: StoredText },
): Promise<Fine | null> {
  if (f.amountCents <= 0) return null;
  const doc: StoredDoc<Fine> = {
    _id: newId(),
    libraryId: lib.id,
    userId: f.userId,
    loanId: f.loanId ?? null,
    amountCents: f.amountCents,
    reason: f.reason,
    status: "open",
    note: f.note ?? null,
    resolvedAt: null,
    resolvedById: null,
    createdAt: new Date(),
  };
  await db.fines.insertOne(doc);
  await notify(db, {
    userId: f.userId,
    libraryId: lib.id,
    kind: "fine",
    title: stored(`notify.fine.${f.reason}`, { amount: money(f.amountCents, lib) }),
    body: f.about,
    href: "/loans?view=mine",
    dedupeKey: `fine:${doc._id}`,
  });
  return fromDoc(doc);
}

// ---------------------------------------------------------------------------
// Loans
// ---------------------------------------------------------------------------

/**
 * Lends a copy. Pass `barcode` to lend a specific copy (scanned at the desk); otherwise the
 * first free copy is used. Serialized per book + backed by a partial unique index on open loans
 * so two people can never get the last copy.
 */
export async function borrowBook({
  libraryId,
  bookId,
  userId,
  actorId,
  barcode,
}: {
  libraryId: string;
  bookId: string;
  userId: string;
  actorId: string;
  barcode?: string;
}) {
  return withLock(`book:${bookId}`, async () => {
    const db = await getDb();
    const book = await db.books.findOne({ _id: bookId }, { projection: { title: 1, libraryId: 1 } });
    if (!book || book.libraryId !== libraryId) throw new LibraryError("errors.bookGone");
    const lib = await getLibrary(db, libraryId);
    await processHoldQueue(db, bookId);

    const member = await membershipOf(db, libraryId, userId);
    if (!member) throw new LibraryError("errors.notMember");

    const active = await db.loans.find({ libraryId, userId, returnedAt: null }).toArray();
    if (active.some((l) => l.bookId === bookId)) {
      throw new LibraryError(actorId === userId ? "errors.alreadyHaveIt" : "errors.memberHasIt", { member: member.name ?? member.email });
    }
    if (active.length >= lib.maxLoans) throw new LibraryError("errors.loanLimit", { count: lib.maxLoans });
    if (active.some((l) => l.dueAt < new Date())) throw new LibraryError("errors.overdueFirst");
    const owed = await getBalance(db, libraryId, userId);
    if (lib.blockAtCents > 0 && owed >= lib.blockAtCents) {
      throw new LibraryError("errors.finesBlock", { amount: money(owed, lib) });
    }

    const [activeCopies, openCopyIds] = await Promise.all([
      db.copies.find({ bookId, status: "active" }).sort({ barcode: 1 }).toArray(),
      db.loans.distinct("copyId", { bookId, returnedAt: null }),
    ]);
    const busy = new Set(openCopyIds);
    const free = activeCopies.filter((c) => !busy.has(c._id));

    const readyHolds = await db.holds.find({ bookId, status: "ready" }).toArray();
    const myReady = readyHolds.find((h) => h.userId === userId);
    const reservedForOthers = readyHolds.length - (myReady ? 1 : 0);
    if (free.length - reservedForOthers <= 0) {
      throw new LibraryError(reservedForOthers > 0 && free.length > 0 ? "errors.reservedForOthers" : "errors.noCopies");
    }
    let copy = free[0];
    if (barcode) {
      const wanted = barcode.trim().toUpperCase();
      const match = free.find((c) => c.barcode.toUpperCase() === wanted);
      if (!match) throw new LibraryError("errors.copyUnavailable", { barcode: wanted });
      copy = match;
    }

    const now = new Date();
    const loanDoc: StoredDoc<Loan> = {
      _id: newId(),
      libraryId,
      bookId,
      copyId: copy._id,
      userId,
      issuedById: actorId !== userId ? actorId : null,
      borrowedAt: now,
      dueAt: new Date(now.getTime() + lib.loanDays * DAY),
      returnedAt: null,
      renewals: 0,
    };
    try {
      await db.loans.insertOne(loanDoc);
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new LibraryError("errors.noCopies");
      throw err;
    }

    if (myReady) await db.holds.updateOne({ _id: myReady._id }, { $set: { status: "fulfilled" } });
    // A member borrowing directly leaves the queue.
    await db.holds.updateMany({ bookId, userId, status: "waiting" }, { $set: { status: "fulfilled" } });

    await db.activity.insertOne({
      _id: newId(),
      libraryId,
      actorId,
      action: "loan.borrow",
      bookId,
      subjectUserId: userId,
      ...activityText(actorId === userId ? "activity.borrow" : "activity.checkOut", {
        member: member.name ?? member.email,
        title: book.title,
        barcode: copy.barcode,
      }),
      createdAt: new Date(),
    });
    return { loan: fromDoc(loanDoc), barcode: copy.barcode, title: book.title, memberName: member.name ?? member.email };
  });
}

/**
 * Closes a loan. Late returns are charged by the library's fine rules; staff can record the
 * copy's condition at check-in.
 */
export async function returnLoan({
  libraryId,
  loanId,
  actorId,
  isStaff,
  condition,
}: {
  libraryId: string;
  loanId: string;
  actorId: string;
  isStaff: boolean;
  condition?: CopyCondition;
}) {
  const db = await getDb();
  const loan = await db.loans.findOne({ _id: loanId });
  if (!loan || loan.libraryId !== libraryId) throw new LibraryError("errors.loanNotFound");
  if (loan.returnedAt) throw new LibraryError("errors.alreadyReturned");
  if (!isStaff && loan.userId !== actorId) throw new LibraryError("errors.returnOwn");

  return withLock(`book:${loan.bookId}`, async () => {
    const [book, copy, user] = await Promise.all([
      db.books.findOne({ _id: loan.bookId }, { projection: { title: 1, libraryId: 1 } }),
      db.copies.findOne({ _id: loan.copyId }),
      db.users.findOne({ _id: loan.userId }, { projection: { name: 1, email: 1 } }),
    ]);
    if (!book || book.libraryId !== libraryId) throw new LibraryError("errors.bookGone");
    if (!copy) throw new LibraryError("errors.copyNotFound");
    const lib = await getLibrary(db, libraryId);

    const now = new Date();
    const closed = await db.loans.findOneAndUpdate(
      { _id: loanId, returnedAt: null },
      { $set: { returnedAt: now } },
    );
    if (!closed) throw new LibraryError("errors.alreadyReturned");

    if (isStaff && condition && condition !== copy.condition) {
      await db.copies.updateOne({ _id: loan.copyId }, { $set: { condition } });
    }
    const late = loan.dueAt < now;
    const fine = await chargeFine(db, lib, {
      userId: loan.userId,
      loanId,
      amountCents: overdueFineCents(lib, loan.dueAt, now),
      reason: "overdue",
      about: stored("notify.fine.aboutLate", { title: book.title }),
    });
    const memberName = user?.name ?? user?.email ?? "?";
    await db.activity.insertOne({
      _id: newId(),
      libraryId,
      actorId,
      action: "loan.return",
      bookId: loan.bookId,
      subjectUserId: loan.userId,
      ...activityText(fine ? "activity.returnFine" : late ? "activity.returnLate" : "activity.return", {
        member: memberName,
        title: book.title,
        barcode: copy.barcode,
        amount: fine ? money(fine.amountCents, lib) : null,
      }),
      createdAt: new Date(),
    });
    await processHoldQueue(db, loan.bookId);
    return { title: book.title, late, fineCents: fine?.amountCents ?? 0, currency: lib.currency, memberName };
  });
}

/** Desk check-in: scan a copy's barcode instead of finding the loan. */
export async function checkInByBarcode({ libraryId, barcode, actorId, condition }: { libraryId: string; barcode: string; actorId: string; condition?: CopyCondition }) {
  const db = await getDb();
  const code = barcode.trim().toUpperCase();
  if (!code) throw new LibraryError("errors.barcodeRequired");
  const copy = await db.copies.findOne({ barcode: new RegExp(`^${escapeRegex(code)}$`, "i") });
  if (!copy) throw new LibraryError("errors.noSuchBarcode", { barcode: code });
  const book = await db.books.findOne({ _id: copy.bookId }, { projection: { libraryId: 1 } });
  if (!book || book.libraryId !== libraryId) throw new LibraryError("errors.noSuchBarcode", { barcode: code });
  const loan = await db.loans.findOne({ libraryId, copyId: copy._id, returnedAt: null });
  if (!loan) throw new LibraryError("errors.copyNotOnLoan", { barcode: code });
  return returnLoan({ libraryId, loanId: loan._id, actorId, isStaff: true, condition });
}

export async function renewLoan({ libraryId, loanId, actorId, isStaff }: { libraryId: string; loanId: string; actorId: string; isStaff: boolean }) {
  const db = await getDb();
  const loan = await db.loans.findOne({ _id: loanId });
  if (!loan || loan.returnedAt || loan.libraryId !== libraryId) throw new LibraryError("errors.loanNotFound");
  if (!isStaff && loan.userId !== actorId) throw new LibraryError("errors.renewOwn");
  const book = await db.books.findOne({ _id: loan.bookId }, { projection: { title: 1 } });
  if (!book) throw new LibraryError("errors.bookGone");
  const lib = await getLibrary(db, libraryId);
  if (loan.renewals >= lib.maxRenewals) throw new LibraryError("errors.renewLimit", { count: lib.maxRenewals });
  const waiting = await db.holds.findOne({ bookId: loan.bookId, status: "waiting" });
  if (waiting) throw new LibraryError("errors.renewWaiting");

  const base = Math.max(loan.dueAt.getTime(), Date.now());
  const dueAt = new Date(base + lib.loanDays * DAY);
  await db.loans.updateOne({ _id: loanId }, { $set: { dueAt, renewals: loan.renewals + 1 } });
  await db.activity.insertOne({
    _id: newId(),
    libraryId,
    actorId,
    action: "loan.renew",
    bookId: loan.bookId,
    subjectUserId: loan.userId,
    ...activityText("activity.renew", { title: book.title, date: dueAt }),
    createdAt: new Date(),
  });
  return { dueAt, title: book.title };
}

/** Closes a loan whose copy never came back: the copy is marked lost and a fee is charged. */
export async function markLoanLost({ libraryId, loanId, actorId }: { libraryId: string; loanId: string; actorId: string }) {
  const db = await getDb();
  const loan = await db.loans.findOne({ _id: loanId });
  if (!loan || loan.libraryId !== libraryId || loan.returnedAt) throw new LibraryError("errors.loanNotFound");

  return withLock(`book:${loan.bookId}`, async () => {
    const [book, copy, user] = await Promise.all([
      db.books.findOne({ _id: loan.bookId }, { projection: { title: 1, libraryId: 1 } }),
      db.copies.findOne({ _id: loan.copyId }),
      db.users.findOne({ _id: loan.userId }, { projection: { name: 1, email: 1 } }),
    ]);
    if (!book || book.libraryId !== libraryId) throw new LibraryError("errors.bookGone");
    if (!copy) throw new LibraryError("errors.copyNotFound");
    const lib = await getLibrary(db, libraryId);
    const closed = await db.loans.findOneAndUpdate(
      { _id: loanId, returnedAt: null },
      { $set: { returnedAt: new Date() } },
    );
    if (!closed) throw new LibraryError("errors.loanNotFound");
    await db.copies.updateOne({ _id: loan.copyId }, { $set: { status: "lost" } });
    const fine = await chargeFine(db, lib, {
      userId: loan.userId,
      loanId,
      amountCents: lib.lostItemFeeCents,
      reason: "lost",
      note: copy.barcode,
      about: stored("notify.fine.aboutLost", { title: book.title, barcode: copy.barcode }),
    });
    await db.activity.insertOne({
      _id: newId(),
      libraryId,
      actorId,
      action: "copy.lost",
      bookId: loan.bookId,
      subjectUserId: loan.userId,
      ...activityText(fine ? "activity.lostFee" : "activity.lost", {
        member: user?.name ?? user?.email ?? "?",
        title: book.title,
        barcode: copy.barcode,
        amount: fine ? money(fine.amountCents, lib) : null,
      }),
      createdAt: new Date(),
    });
    return { title: book.title, barcode: copy.barcode, feeCents: fine?.amountCents ?? 0, currency: lib.currency };
  });
}

// ---------------------------------------------------------------------------
// Holds
// ---------------------------------------------------------------------------

export async function placeHold({ libraryId, bookId, userId }: { libraryId: string; bookId: string; userId: string }) {
  return withLock(`book:${bookId}`, async () => {
    const db = await getDb();
    const book = await db.books.findOne({ _id: bookId }, { projection: { title: 1, libraryId: 1 } });
    if (!book || book.libraryId !== libraryId) throw new LibraryError("errors.bookGone");
    if (!(await membershipOf(db, libraryId, userId))) throw new LibraryError("errors.youNotMember");
    const existing = await db.holds.findOne({ bookId, userId, status: { $in: ["waiting", "ready"] } });
    if (existing) throw new LibraryError("errors.alreadyWaiting");
    const hasIt = await db.loans.findOne({ bookId, userId, returnedAt: null });
    if (hasIt) throw new LibraryError("errors.alreadyHaveIt");

    const now = new Date();
    const holdId = newId();
    await db.holds.insertOne({
      _id: holdId,
      libraryId,
      bookId,
      userId,
      status: "waiting",
      readyAt: null,
      expiresAt: null,
      createdAt: now,
    });
    const member = await db.users.findOne({ _id: userId }, { projection: { name: 1, email: 1 } });
    await db.activity.insertOne({
      _id: newId(),
      libraryId,
      actorId: userId,
      action: "hold.place",
      bookId,
      subjectUserId: userId,
      ...activityText("activity.holdPlace", { member: member?.name ?? member?.email ?? "?", title: book.title }),
      createdAt: new Date(),
    });
    await processHoldQueue(db, bookId);
    const waitingDocs = await db.holds.find({ bookId, status: "waiting" }).sort({ createdAt: 1 }).toArray();
    const idx = waitingDocs.findIndex((h) => h._id === holdId);
    const position = idx >= 0 ? idx + 1 : 0;
    return { title: book.title, position };
  });
}

export async function cancelHold({ libraryId, holdId, actorId, isStaff }: { libraryId: string; holdId: string; actorId: string; isStaff: boolean }) {
  const db = await getDb();
  const hold = await db.holds.findOne({ _id: holdId });
  if (!hold || hold.libraryId !== libraryId || !["waiting", "ready"].includes(hold.status)) throw new LibraryError("errors.holdNotFound");
  if (!isStaff && hold.userId !== actorId) throw new LibraryError("errors.cancelOwn");
  const book = await db.books.findOne({ _id: hold.bookId }, { projection: { title: 1 } });
  await db.holds.updateOne({ _id: holdId }, { $set: { status: "cancelled" } });
  await processHoldQueue(db, hold.bookId);
  return { title: book?.title ?? "" };
}

// ---------------------------------------------------------------------------
// Copies
// ---------------------------------------------------------------------------

/** Next free barcodes for a library, e.g. CEN-00071. Call inside the library lock. */
async function nextBarcodes(db: DB, lib: Library, count: number) {
  const prefix = `${lib.code}-`;
  const rx = new RegExp(`^${escapeRegex(prefix)}(\\d+)$`);
  const existing = await db.copies.find({ barcode: rx }, { projection: { barcode: 1 } }).toArray();
  let max = 0;
  for (const c of existing) {
    const m = rx.exec(c.barcode);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return Array.from({ length: count }, (_, i) => `${prefix}${String(max + i + 1).padStart(5, "0")}`);
}

/** Adds copies with fresh barcodes. */
export async function addCopies({
  libraryId,
  bookId,
  count,
  condition = "new",
  actorId,
}: {
  libraryId: string;
  bookId: string;
  count: number;
  condition?: CopyCondition;
  actorId: string | null;
}) {
  if (!Number.isInteger(count) || count < 1 || count > 50) throw new LibraryError("errors.copyCount");
  return withLock(`lib:${libraryId}`, () =>
    withLock(`book:${bookId}`, async () => {
      const db = await getDb();
      const book = await db.books.findOne({ _id: bookId }, { projection: { title: 1, libraryId: 1 } });
      if (!book || book.libraryId !== libraryId) throw new LibraryError("errors.bookGone");
      const lib = await getLibrary(db, libraryId);
      const barcodes = await nextBarcodes(db, lib, count);
      const now = new Date();
      const docs: StoredDoc<Copy>[] = barcodes.map((barcode) => ({
        _id: newId(),
        bookId,
        barcode,
        condition,
        status: "active",
        note: null,
        acquiredAt: now,
        createdAt: now,
      }));
      await db.copies.insertMany(docs);
      if (actorId) {
        await db.activity.insertOne({
          _id: newId(),
          libraryId,
          actorId,
          action: "copy.add",
          bookId,
          subjectUserId: null,
          ...activityText(count === 1 ? "activity.copyAddOne" : "activity.copyAdd", {
            count,
            title: book.title,
            first: barcodes[0],
            last: barcodes.at(-1),
          }),
          createdAt: new Date(),
        });
      }
      await processHoldQueue(db, bookId); // new copies may serve the waitlist
      return { title: book.title, barcodes };
    }),
  );
}

/** Change a copy's condition or status. Copies on loan can't be withdrawn (use "mark lost"). */
export async function updateCopy({
  libraryId,
  copyId,
  condition,
  status,
  note,
  actorId,
}: {
  libraryId: string;
  copyId: string;
  condition?: CopyCondition;
  status?: CopyStatus;
  note?: string | null;
  actorId: string;
}) {
  const db = await getDb();
  const copy = await db.copies.findOne({ _id: copyId });
  if (!copy) throw new LibraryError("errors.copyNotFound");

  return withLock(`book:${copy.bookId}`, async () => {
    const book = await db.books.findOne({ _id: copy.bookId }, { projection: { title: 1, libraryId: 1 } });
    if (!book || book.libraryId !== libraryId) throw new LibraryError("errors.copyNotFound");
    if (status && status !== "active" && status !== copy.status) {
      const onLoan = await db.loans.findOne({ copyId, returnedAt: null });
      if (onLoan) throw new LibraryError("errors.copyOnLoan", { barcode: copy.barcode });
    }
    const patch: Partial<StoredDoc<Copy>> = {};
    if (condition && condition !== copy.condition) patch.condition = condition;
    if (status && status !== copy.status) patch.status = status;
    if (note !== undefined && (note || null) !== copy.note) patch.note = note || null;
    if (!Object.keys(patch).length) return { barcode: copy.barcode, title: book.title, what: "unchanged" as const };
    await db.copies.updateOne({ _id: copyId }, { $set: patch });
    const what = patch.status ?? (patch.condition ? ("condition" as const) : ("note" as const));
    await db.activity.insertOne({
      _id: newId(),
      libraryId,
      actorId,
      action: "copy.update",
      bookId: copy.bookId,
      subjectUserId: null,
      ...activityText(`activity.copyUpdate.${what}`, {
        barcode: copy.barcode,
        title: book.title,
        condition: keyParam(`conditions.${patch.condition ?? copy.condition}`),
      }),
      createdAt: new Date(),
    });
    await processHoldQueue(db, copy.bookId);
    return { barcode: copy.barcode, title: book.title, what };
  });
}

// ---------------------------------------------------------------------------
// Fines
// ---------------------------------------------------------------------------

export async function resolveFine({
  libraryId,
  fineId,
  outcome,
  actorId,
  note,
}: {
  libraryId: string;
  fineId: string;
  outcome: "paid" | "waived";
  actorId: string;
  note?: string;
}) {
  const db = await getDb();
  const fine = await db.fines.findOne({ _id: fineId });
  if (!fine || fine.libraryId !== libraryId) throw new LibraryError("errors.fineNotFound");
  if (fine.status !== "open") throw new LibraryError("errors.fineSettled");
  const lib = await getLibrary(db, libraryId);
  const updated = await db.fines.findOneAndUpdate(
    { _id: fineId, status: "open" },
    { $set: { status: outcome, resolvedAt: new Date(), resolvedById: actorId, note: note?.trim() || fine.note } },
  );
  if (!updated) throw new LibraryError("errors.fineSettled");
  const user = await db.users.findOne({ _id: fine.userId }, { projection: { name: 1, email: 1 } });
  const memberName = user?.name ?? user?.email ?? "?";
  const amount = money(fine.amountCents, lib);
  await db.activity.insertOne({
    _id: newId(),
    libraryId,
    actorId,
    action: outcome === "paid" ? "fine.paid" : "fine.waived",
    bookId: null,
    subjectUserId: fine.userId,
    ...activityText(outcome === "paid" ? "activity.finePaid" : "activity.fineWaived", {
      amount,
      reason: keyParam(`fineReasons.${fine.reason}`),
      member: memberName,
    }),
    createdAt: new Date(),
  });
  return { amount, memberName };
}

/** A manual charge at the desk, e.g. for a damaged book. */
export async function addFine({
  libraryId,
  userId,
  amountCents,
  reason,
  note,
  actorId,
}: {
  libraryId: string;
  userId: string;
  amountCents: number;
  reason: "damaged" | "lost" | "overdue";
  note?: string;
  actorId: string;
}) {
  if (!Number.isInteger(amountCents) || amountCents < 1 || amountCents > 100_000) throw new LibraryError("errors.fineAmount");
  const db = await getDb();
  const member = await membershipOf(db, libraryId, userId);
  if (!member) throw new LibraryError("errors.notMember");
  const lib = await getLibrary(db, libraryId);
  const about = note?.trim() ? stored("notify.fine.aboutNote", { note: note.trim() }) : stored("notify.fine.aboutCharge");
  const fine = await chargeFine(db, lib, { userId, amountCents, reason, note, about });
  await db.activity.insertOne({
    _id: newId(),
    libraryId,
    actorId,
    action: "fine.add",
    bookId: null,
    subjectUserId: userId,
    ...activityText("activity.fineAdd", {
      amount: money(amountCents, lib),
      reason: keyParam(`fineReasons.${reason}`),
      member: member.name ?? member.email,
    }),
    createdAt: new Date(),
  });
  return { fine, memberName: member.name ?? member.email, amount: money(amountCents, lib) };
}

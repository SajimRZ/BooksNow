import "server-only";
import { getDb } from "@/lib/db/client";
import { getSimilarBooks, hydrateBookList } from "@/lib/library";

/**
 * Read-only queries for the public catalogue (no sign-in). They select only catalogue data and
 * counts: never member names, emails, loans or barcodes. Unlike the signed-in pages they also
 * never write (no hold-queue processing), so anonymous visitors can't change anything.
 */

export type PublicLibrary = {
  id: string;
  name: string;
  slug: string;
  tagline: string | null;
  loanDays: number;
  maxRenewals: number;
};

export async function listPublicLibraries(): Promise<PublicLibrary[]> {
  const db = await getDb();
  const docs = await db.libraries
    .find({}, { projection: { name: 1, slug: 1, tagline: 1, loanDays: 1, maxRenewals: 1 } })
    .sort({ createdAt: 1 })
    .toArray();
  return docs.map((l) => ({
    id: l._id,
    name: l.name,
    slug: l.slug,
    tagline: l.tagline,
    loanDays: l.loanDays,
    maxRenewals: l.maxRenewals,
  }));
}

/** The library a public page shows: the one named in the URL, else the first. */
export async function resolvePublicLibrary(slug: string | undefined) {
  const all = await listPublicLibraries();
  return { libraries: all, library: all.find((l) => l.slug === slug) ?? all[0] ?? null };
}

export async function getPublicBook(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const db = await getDb();
  const doc = await db.books.findOne({ _id: id });
  if (!doc) return null;
  const [hydrated] = await hydrateBookList(db, [doc]);
  const book = { ...hydrated, description: doc.description };

  const [libDoc, earliestLoan, reviewDocs, similar] = await Promise.all([
    db.libraries.findOne(
      { _id: book.libraryId },
      { projection: { name: 1, slug: 1, tagline: 1, loanDays: 1, maxRenewals: 1 } },
    ),
    db.loans.find({ bookId: id, returnedAt: null }, { projection: { dueAt: 1 } }).sort({ dueAt: 1 }).limit(1).toArray(),
    // Reviews are shown without names.
    db.reviews
      .find({ bookId: id, body: { $nin: [null, ""] } }, { projection: { rating: 1, body: 1, createdAt: 1 } })
      .sort({ createdAt: -1 })
      .limit(6)
      .toArray(),
    getSimilarBooks(book),
  ]);

  const library: PublicLibrary | null = libDoc
    ? {
        id: libDoc._id,
        name: libDoc.name,
        slug: libDoc.slug,
        tagline: libDoc.tagline,
        loanDays: libDoc.loanDays,
        maxRenewals: libDoc.maxRenewals,
      }
    : undefined!;

  return {
    book,
    library,
    nextDue: earliestLoan[0]?.dueAt ?? null,
    reviews: reviewDocs.map((r) => ({ id: r._id, rating: r.rating, body: r.body, createdAt: r.createdAt })),
    similar,
  };
}

import "server-only";
import { getDb } from "@/lib/db/client";
import { fromDoc } from "@/lib/db/schema";

const DAY = 24 * 60 * 60 * 1000;

function periodKey(date: Date, bucket: "week" | "month"): string {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  if (bucket === "month") d.setUTCDate(1);
  else d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // Monday
  return d.toISOString().slice(0, 10);
}

export async function getLibraryStats(libraryId: string) {
  const db = await getDb();
  const now = new Date();
  const bookIds = await db.books.distinct("_id", { libraryId });
  const [titles, copyCount, onLoan, overdue, members, waiting, last30, owedDocs] = await Promise.all([
    Promise.resolve(bookIds.length),
    bookIds.length ? db.copies.countDocuments({ bookId: { $in: bookIds }, status: "active" }) : Promise.resolve(0),
    db.loans.countDocuments({ libraryId, returnedAt: null }),
    db.loans.countDocuments({ libraryId, returnedAt: null, dueAt: { $lt: now } }),
    db.memberships.countDocuments({ libraryId, role: "member" }),
    db.holds.countDocuments({ libraryId, status: "waiting" }),
    db.loans.countDocuments({ libraryId, borrowedAt: { $gte: new Date(now.getTime() - 30 * DAY) } }),
    db.fines.find({ libraryId, status: "open" }, { projection: { amountCents: 1, userId: 1 } }).toArray(),
  ]);
  const owedCents = owedDocs.reduce((sum, f) => sum + f.amountCents, 0);
  const owingMembers = new Set(owedDocs.map((f) => f.userId)).size;
  return {
    titles,
    copies: copyCount,
    onLoan,
    overdue,
    members,
    waiting,
    loans30d: last30,
    owedCents,
    owingMembers,
    utilisation: copyCount ? Math.round((onLoan / copyCount) * 100) : 0,
  };
}

/** Loans started per week for the last N weeks (zero-filled). */
export async function getWeeklyLoans(libraryId: string, weeks = 12) {
  const db = await getDb();
  const since = new Date(Date.now() - weeks * 7 * DAY);
  const docs = await db.loans
    .find({ libraryId, borrowedAt: { $gte: since } }, { projection: { borrowedAt: 1 } })
    .toArray();
  const byWeek = new Map<string, number>();
  for (const d of docs) {
    const k = periodKey(d.borrowedAt, "week");
    byWeek.set(k, (byWeek.get(k) ?? 0) + 1);
  }
  const out: { week: string; loans: number }[] = [];
  const start = new Date(since);
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  for (let d = start; d <= new Date(); d = new Date(d.getTime() + 7 * DAY)) {
    const key = d.toISOString().slice(0, 10);
    out.push({ week: key, loans: byWeek.get(key) ?? 0 });
  }
  return out.slice(-weeks);
}

export async function getGenreBreakdown(libraryId: string, days = 90) {
  const db = await getDb();
  const docs = await db.loans
    .find({ libraryId, borrowedAt: { $gte: new Date(Date.now() - days * DAY) } }, { projection: { bookId: 1 } })
    .toArray();
  if (!docs.length) return [];
  const bookDocs = await db.books.find({ libraryId }, { projection: { genre: 1 } }).toArray();
  const genreByBook = new Map(bookDocs.map((b) => [b._id, b.genre ?? "Other"]));
  const counts = new Map<string, number>();
  for (const l of docs) {
    const g = genreByBook.get(l.bookId) ?? "Other";
    counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([genre, loans]) => ({ genre, loans }))
    .sort((a, b) => b.loans - a.loans)
    .slice(0, 7);
}

export async function getTopBooks(libraryId: string, limit = 5, days = 90) {
  const db = await getDb();
  const docs = await db.loans
    .find({ libraryId, borrowedAt: { $gte: new Date(Date.now() - days * DAY) } }, { projection: { bookId: 1 } })
    .toArray();
  if (!docs.length) return [];
  const counts = new Map<string, number>();
  for (const l of docs) counts.set(l.bookId, (counts.get(l.bookId) ?? 0) + 1);
  const bookDocs = await db.books
    .find({ _id: { $in: [...counts.keys()] } }, { projection: { title: 1, author: 1, coverUrl: 1 } })
    .toArray();
  return bookDocs
    .map((b) => ({
      id: b._id,
      title: b.title,
      author: b.author,
      coverUrl: b.coverUrl,
      loans: counts.get(b._id) ?? 0,
    }))
    .sort((a, b) => b.loans - a.loans)
    .slice(0, limit);
}

export async function getOverdueLoans(libraryId: string, limit = 6) {
  const db = await getDb();
  const docs = await db.loans
    .find({ libraryId, returnedAt: null, dueAt: { $lt: new Date() } })
    .sort({ dueAt: 1 })
    .limit(limit)
    .toArray();
  if (!docs.length) return [];
  const [bookDocs, userDocs] = await Promise.all([
    db.books.find({ _id: { $in: [...new Set(docs.map((d) => d.bookId))] } }, { projection: { title: 1 } }).toArray(),
    db.users.find({ _id: { $in: [...new Set(docs.map((d) => d.userId))] } }, { projection: { name: 1, email: 1 } }).toArray(),
  ]);
  const bookMap = new Map(bookDocs.map((b) => [b._id, { id: b._id, title: b.title }]));
  const userMap = new Map(userDocs.map((u) => [u._id, { name: u.name, email: u.email }]));
  return docs.map((l) => ({
    ...fromDoc(l),
    book: bookMap.get(l.bookId) ?? { id: l.bookId, title: "" },
    user: userMap.get(l.userId) ?? { name: null, email: "" },
  }));
}

export async function getRecentActivity(libraryId: string, limit = 8) {
  const db = await getDb();
  const docs = await db.activity.find({ libraryId }).sort({ createdAt: -1 }).limit(limit).toArray();
  const actorIds = [...new Set(docs.map((a) => a.actorId).filter((id): id is string => Boolean(id)))];
  const actors = actorIds.length
    ? await db.users.find({ _id: { $in: actorIds } }, { projection: { name: 1 } }).toArray()
    : [];
  const actorMap = new Map(actors.map((u) => [u._id, { name: u.name }]));
  return docs.map((a) => ({
    ...fromDoc(a),
    actor: a.actorId ? actorMap.get(a.actorId) ?? null : null,
  }));
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export const REPORT_RANGES = [30, 90, 365] as const;
export type ReportRange = (typeof REPORT_RANGES)[number];

/** Everything on the reports page for one library and period. */
export async function getReport(libraryId: string, days: ReportRange) {
  const db = await getDb();
  const now = new Date();
  const since = new Date(Date.now() - days * DAY);
  const bucket = days > 90 ? "month" : "week";

  const [libLoans, returnedLoans, libFines, newMembers, bookDocs] = await Promise.all([
    db.loans.find({ libraryId, borrowedAt: { $gte: since } }).toArray(),
    db.loans.find({ libraryId, returnedAt: { $gte: since } }).toArray(),
    db.fines.find({ libraryId }).toArray(),
    db.memberships.countDocuments({ libraryId, createdAt: { $gte: since } }),
    db.books.find({ libraryId }, { projection: { title: 1, author: 1, genre: 1 } }).toArray(),
  ]);

  const bookIds = bookDocs.map((b) => b._id);
  const [userDocs, copyDocs] = await Promise.all([
    libLoans.length
      ? db.users.find({ _id: { $in: [...new Set(libLoans.map((l) => l.userId))] } }, { projection: { name: 1, email: 1 } }).toArray()
      : Promise.resolve([]),
    bookIds.length ? db.copies.find({ bookId: { $in: bookIds } }, { projection: { status: 1, condition: 1 } }).toArray() : Promise.resolve([]),
  ]);

  const bookMap = new Map(bookDocs.map((b) => [b._id, b]));
  const userMap = new Map(userDocs.map((u) => [u._id, u]));

  const borrowers = new Set(libLoans.map((l) => l.userId)).size;
  const titlesBorrowed = new Set(libLoans.map((l) => l.bookId)).size;
  const lateReturns = returnedLoans.filter((l) => l.returnedAt && l.returnedAt > l.dueAt).length;
  const avgLoanDays = returnedLoans.length
    ? Math.round(
        (returnedLoans.reduce((s, l) => s + ((l.returnedAt!.getTime() - l.borrowedAt.getTime()) / DAY), 0) / returnedLoans.length) * 10,
      ) / 10
    : 0;

  let finesCharged = 0;
  let finesCollected = 0;
  let finesWaived = 0;
  let finesOutstanding = 0;
  const fineBy = new Map<string, number>();
  for (const f of libFines) {
    if (f.createdAt >= since) {
      finesCharged += f.amountCents;
      const pk = periodKey(f.createdAt, bucket);
      fineBy.set(pk, (fineBy.get(pk) ?? 0) + f.amountCents);
    }
    if (f.status === "paid" && f.resolvedAt && f.resolvedAt >= since) finesCollected += f.amountCents;
    if (f.status === "waived" && f.resolvedAt && f.resolvedAt >= since) finesWaived += f.amountCents;
    if (f.status === "open") finesOutstanding += f.amountCents;
  }

  const loanBy = new Map<string, { loans: number; late: number }>();
  const genreCounts = new Map<string, number>();
  const bookCounts = new Map<string, number>();
  const memberCounts = new Map<string, number>();
  for (const l of libLoans) {
    const pk = periodKey(l.borrowedAt, bucket);
    const cur = loanBy.get(pk) ?? { loans: 0, late: 0 };
    cur.loans++;
    if ((l.returnedAt ?? now) > l.dueAt) cur.late++;
    loanBy.set(pk, cur);

    const g = bookMap.get(l.bookId)?.genre ?? "Other";
    genreCounts.set(g, (genreCounts.get(g) ?? 0) + 1);
    bookCounts.set(l.bookId, (bookCounts.get(l.bookId) ?? 0) + 1);
    memberCounts.set(l.userId, (memberCounts.get(l.userId) ?? 0) + 1);
  }

  // Zero-filled periods so the chart has no gaps.
  const periods: { period: string; loans: number; late: number; finesCents: number }[] = [];
  const cursor = new Date(since);
  cursor.setUTCHours(0, 0, 0, 0);
  if (bucket === "month") cursor.setUTCDate(1);
  else cursor.setUTCDate(cursor.getUTCDate() - ((cursor.getUTCDay() + 6) % 7));
  while (cursor <= now) {
    const key = cursor.toISOString().slice(0, 10);
    periods.push({
      period: key,
      loans: loanBy.get(key)?.loans ?? 0,
      late: loanBy.get(key)?.late ?? 0,
      finesCents: fineBy.get(key) ?? 0,
    });
    if (bucket === "month") cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    else cursor.setUTCDate(cursor.getUTCDate() + 7);
  }

  const genres = [...genreCounts.entries()]
    .map(([genre, loans]) => ({ genre, loans }))
    .sort((a, b) => b.loans - a.loans)
    .slice(0, 8);
  const topBooks = [...bookCounts.entries()]
    .map(([id, loans]) => ({
      id,
      title: bookMap.get(id)?.title ?? "",
      author: bookMap.get(id)?.author ?? "",
      loans,
    }))
    .sort((a, b) => b.loans - a.loans || a.title.localeCompare(b.title))
    .slice(0, 8);
  const topMembers = [...memberCounts.entries()]
    .map(([id, loans]) => {
      const u = userMap.get(id);
      return { id, name: u?.name ?? u?.email ?? "Member", loans };
    })
    .sort((a, b) => b.loans - a.loans || a.name.localeCompare(b.name))
    .slice(0, 8);

  const active = copyDocs.filter((c) => c.status === "active");
  return {
    days,
    bucket,
    since,
    summary: {
      loans: libLoans.length,
      borrowers,
      titlesBorrowed,
      returns: returnedLoans.length,
      lateReturns,
      lateRate: returnedLoans.length ? Math.round((lateReturns / returnedLoans.length) * 1000) / 10 : 0,
      avgLoanDays,
      newMembers,
      finesCharged,
      finesCollected,
      finesWaived,
      finesOutstanding,
    },
    periods,
    genres,
    topBooks,
    topMembers,
    collection: {
      active: active.length,
      lost: copyDocs.filter((c) => c.status === "lost").length,
      withdrawn: copyDocs.filter((c) => c.status === "withdrawn").length,
      byCondition: (["new", "good", "fair", "poor", "damaged"] as const).map((condition) => ({
        condition,
        n: active.filter((c) => c.condition === condition).length,
      })),
    },
  };
}

/** Every loan started in the period, for CSV export. */
export async function getLoanRows(libraryId: string, days: ReportRange) {
  const db = await getDb();
  const docs = await db.loans
    .find({ libraryId, borrowedAt: { $gte: new Date(Date.now() - days * DAY) } })
    .sort({ borrowedAt: 1 })
    .toArray();
  if (!docs.length) return [];
  const [bookDocs, copyDocs, userDocs] = await Promise.all([
    db.books.find({ _id: { $in: [...new Set(docs.map((l) => l.bookId))] } }, { projection: { title: 1, author: 1 } }).toArray(),
    db.copies.find({ _id: { $in: [...new Set(docs.map((l) => l.copyId))] } }, { projection: { barcode: 1 } }).toArray(),
    db.users.find({ _id: { $in: [...new Set(docs.map((l) => l.userId))] } }, { projection: { name: 1, email: 1 } }).toArray(),
  ]);
  const bookMap = new Map(bookDocs.map((b) => [b._id, b]));
  const copyMap = new Map(copyDocs.map((c) => [c._id, c]));
  const userMap = new Map(userDocs.map((u) => [u._id, u]));
  return docs.map((l) => ({
    borrowedAt: l.borrowedAt,
    dueAt: l.dueAt,
    returnedAt: l.returnedAt,
    renewals: l.renewals,
    title: bookMap.get(l.bookId)?.title ?? "",
    author: bookMap.get(l.bookId)?.author ?? "",
    barcode: copyMap.get(l.copyId)?.barcode ?? "",
    member: userMap.get(l.userId)?.name ?? null,
    email: userMap.get(l.userId)?.email ?? "",
  }));
}

export async function getFineRows(libraryId: string, days: ReportRange) {
  const db = await getDb();
  const docs = await db.fines
    .find({ libraryId, createdAt: { $gte: new Date(Date.now() - days * DAY) } })
    .sort({ createdAt: 1 })
    .toArray();
  if (!docs.length) return [];
  const userDocs = await db.users
    .find({ _id: { $in: [...new Set(docs.map((f) => f.userId))] } }, { projection: { name: 1, email: 1 } })
    .toArray();
  const userMap = new Map(userDocs.map((u) => [u._id, u]));
  return docs.map((f) => ({
    createdAt: f.createdAt,
    amountCents: f.amountCents,
    reason: f.reason,
    status: f.status,
    resolvedAt: f.resolvedAt,
    note: f.note,
    member: userMap.get(f.userId)?.name ?? null,
    email: userMap.get(f.userId)?.email ?? "",
  }));
}

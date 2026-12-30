// Notifications and the daily reminder job. Deliberately free of `server-only` so the seed
// script can run the same job to give the demo realistic notifications.
import { newId, type DB } from "@/lib/db/client";
import { fromDoc, isDuplicateKeyError, type StoredDoc, type Notification, type NotificationKind } from "@/lib/db/schema";
import { emailConfigured, isDeliverable, sendEmail } from "@/lib/email";
import { daysLate, overdueFineCents } from "@/lib/money";
import { english, stored, type StoredText } from "@/i18n/stored";

const DAY = 24 * 60 * 60 * 1000;
/** Members get a "due soon" reminder this many days before the due date. */
export const DUE_SOON_DAYS = 2;

export type NewNotification = {
  userId: string;
  libraryId: string;
  kind: NotificationKind;
  href?: string | null;
  dedupeKey: string;
  title: StoredText;
  body: StoredText;
};

/**
 * Creates a notification unless one with the same dedupe key already exists. Title and body are
 * stored as message keys (shown in each reader's language) plus an English copy for email.
 */
export async function notify(db: DB, { title, body, href = null, ...n }: NewNotification): Promise<Notification | undefined> {
  const doc: StoredDoc<Notification> = {
    _id: newId(),
    ...n,
    href,
    title: english(title),
    body: english(body),
    i18n: { title, body },
    readAt: null,
    emailedAt: null,
    createdAt: new Date(),
  };
  try {
    await db.notifications.insertOne(doc);
    return fromDoc(doc);
  } catch (err) {
    if (isDuplicateKeyError(err)) return undefined;
    throw err;
  }
}

/**
 * Daily job: "due soon" reminders, and overdue reminders on the first day and then weekly.
 * The dedupe key makes it safe to run as often as you like.
 */
export async function generateReminders(db: DB, now = new Date()) {
  const libs = (await db.libraries.find({}).toArray()).map((l) => fromDoc(l));
  let created = 0;
  for (const lib of libs) {
    const open = await db.loans
      .find({
        libraryId: lib.id,
        returnedAt: null,
        dueAt: { $lte: new Date(now.getTime() + DUE_SOON_DAYS * DAY) },
      })
      .toArray();
    if (!open.length) continue;
    const bookIds = Array.from(new Set(open.map((l) => l.bookId)));
    const bookDocs = await db.books.find({ _id: { $in: bookIds } }, { projection: { title: 1 } }).toArray();
    const bookTitle = new Map(bookDocs.map((b) => [b._id, b.title]));

    for (const loan of open) {
      const title = bookTitle.get(loan.bookId);
      if (!title) continue;
      const href = "/loans?view=mine";
      // Due later today still counts as "due", not overdue (fines count calendar days).
      if (loan.dueAt >= now || daysLate(loan.dueAt, now) === 0) {
        const row = await notify(db, {
          userId: loan.userId,
          libraryId: lib.id,
          kind: "due_soon",
          title:
            daysLate(now, loan.dueAt) === 0
              ? stored("notify.dueToday.title", { title })
              : stored("notify.dueSoon.title", { title, date: loan.dueAt }),
          body: lib.finePerDayCents
            ? stored("notify.dueSoon.bodyFine", { library: lib.name, amount: { cents: lib.finePerDayCents, currency: lib.currency } })
            : stored("notify.dueSoon.body", { library: lib.name }),
          href,
          dedupeKey: `due_soon:${loan._id}:${loan.dueAt.toISOString().slice(0, 10)}`,
        });
        if (row) created++;
      } else {
        const late = daysLate(loan.dueAt, now);
        const week = Math.floor((late - 1) / 7);
        const fine = overdueFineCents(lib, loan.dueAt, now);
        const row = await notify(db, {
          userId: loan.userId,
          libraryId: lib.id,
          kind: "overdue",
          title: stored("notify.overdue.title", { title, count: late }),
          body: fine
            ? stored("notify.overdue.bodyFine", { library: lib.name, amount: { cents: fine, currency: lib.currency } })
            : stored("notify.overdue.body", { library: lib.name }),
          href,
          dedupeKey: `overdue:${loan._id}:${loan.dueAt.toISOString().slice(0, 10)}:w${week}`,
        });
        if (row) created++;
      }
    }
  }
  return { created };
}

/** Emails notifications that haven't been emailed yet (only when email is configured). */
export async function deliverPendingEmails(db: DB, { since = new Date(Date.now() - 2 * DAY), limit = 100 } = {}) {
  if (!emailConfigured()) return { sent: 0, skipped: true };
  const notes = await db.notifications
    .find({ emailedAt: null, createdAt: { $gte: since } })
    .limit(limit * 2)
    .toArray();
  if (!notes.length) return { sent: 0, skipped: false };

  const userIds = Array.from(new Set(notes.map((n) => n.userId)));
  const libIds = Array.from(new Set(notes.map((n) => n.libraryId)));
  const [userDocs, libDocs] = await Promise.all([
    db.users.find({ _id: { $in: userIds }, isDemo: false }).toArray(),
    db.libraries.find({ _id: { $in: libIds } }, { projection: { name: 1 } }).toArray(),
  ]);
  const userMap = new Map(userDocs.map((u) => [u._id, u]));
  const libMap = new Map(libDocs.map((l) => [l._id, l.name]));

  const sendable = notes
    .map((n) => ({ n, user: userMap.get(n.userId), library: libMap.get(n.libraryId) }))
    .filter((p): p is { n: StoredDoc<Notification>; user: NonNullable<typeof p.user>; library: string } => Boolean(p.user && p.library && isDeliverable(p.user.email)))
    .slice(0, limit);

  const appUrl = process.env.APP_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");
  const sentIds: string[] = [];
  for (const p of sendable) {
    const ok = await sendEmail({
      to: p.user.email,
      subject: p.n.title.replace(/[“”]/g, '"'),
      text: `Hi ${p.user.name?.split(" ")[0] ?? "there"},\n\n${p.n.body}\n\n${p.n.href && appUrl ? `${appUrl}${p.n.href}\n\n` : ""}${p.library}`,
    });
    if (ok) sentIds.push(p.n._id);
  }
  if (sentIds.length) {
    await db.notifications.updateMany({ _id: { $in: sentIds } }, { $set: { emailedAt: new Date() } });
  }
  return { sent: sentIds.length, skipped: false };
}

/** Housekeeping: drop read notifications older than 60 days. */
export async function pruneNotifications(db: DB, now = new Date()) {
  await db.notifications.deleteMany({ readAt: { $lt: new Date(now.getTime() - 60 * DAY) } });
}

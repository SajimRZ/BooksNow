import { AppShell } from "@/components/shell/app-shell";
import { getDb } from "@/lib/db/client";
import { can } from "@/lib/permissions";
import { requireUser } from "@/lib/session";
import { getI18n } from "@/i18n/server";
import { renderStored } from "@/i18n/stored";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const db = await getDb();
  const i18n = await getI18n();
  const staff = can(user.role, "loans:manage");
  const lib = user.library.id;

  // Little red counters in the sidebar: overdue loans (staff) or your own overdue + ready holds.
  const [overdue, ready, recentDocs, unread] = await Promise.all([
    db.loans.countDocuments({
      libraryId: lib,
      returnedAt: null,
      dueAt: { $lt: new Date() },
      ...(staff ? {} : { userId: user.id }),
    }),
    db.holds.countDocuments({ libraryId: lib, status: "ready", userId: user.id }),
    db.notifications.find({ userId: user.id }).sort({ createdAt: -1 }).limit(30).toArray(),
    db.notifications.countDocuments({ userId: user.id, readAt: null }),
  ]);

  const sortedRecent = recentDocs
    .sort((a, b) => Number(a.readAt !== null) - Number(b.readAt !== null) || b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 15);
  const libIds = [...new Set(sortedRecent.map((n) => n.libraryId))];
  const libDocs = libIds.length
    ? await db.libraries.find({ _id: { $in: libIds } }, { projection: { name: 1 } }).toArray()
    : [];
  const libNames = new Map(libDocs.map((l) => [l._id, l.name]));

  return (
    <AppShell
      user={user}
      badges={{ "/loans": overdue + ready }}
      notifications={{
        unread,
        items: sortedRecent.map((n) => ({
          id: n._id,
          kind: n.kind,
          title: renderStored(i18n, n.i18n?.title, n.title),
          body: renderStored(i18n, n.i18n?.body, n.body),
          href: n.href,
          library: libNames.get(n.libraryId) ?? "",
          libraryId: n.libraryId,
          read: Boolean(n.readAt),
          createdAt: n.createdAt.toISOString(),
        })),
      }}
    >
      {children}
    </AppShell>
  );
}

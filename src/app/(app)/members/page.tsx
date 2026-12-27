import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/books/bits";
import { initials } from "@/lib/format";
import { getDb } from "@/lib/db/client";
import { fromDoc } from "@/lib/db/schema";
import { can, PERMISSIONS } from "@/lib/permissions";
import { requirePermissionPage } from "@/lib/session";
import { cn } from "@/lib/utils";
import { AddPersonDialog, ChargeFineDialog, FineButtons } from "./member-tools";
import { RoleSelect } from "./role-select";
import { getI18n } from "@/i18n/server";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("nav.members") };
}

export default async function MembersPage() {
  const me = await requirePermissionPage("loans:manage");
  const lib = me.library;
  const isAdmin = can(me.role, "users:manage");
  const canFine = can(me.role, "fines:manage");
  const db = await getDb();
  const { t, money, date } = await getI18n();
  const m = (cents: number) => money(cents, lib.currency);

  const now = new Date();
  const [memberDocs, loanDocs, openFineDocs] = await Promise.all([
    db.memberships.find({ libraryId: lib.id }).toArray(),
    db.loans.find({ libraryId: lib.id }, { projection: { userId: 1, bookId: 1, returnedAt: 1, dueAt: 1 } }).toArray(),
    db.fines.find({ libraryId: lib.id, status: "open" }).sort({ createdAt: -1 }).toArray(),
  ]);
  const userIds = [...new Set([...memberDocs.map((m) => m.userId), ...openFineDocs.map((f) => f.userId)])];
  const fineLoanIds = openFineDocs.map((f) => f.loanId).filter((id): id is string => Boolean(id));
  const [userDocs, fineLoanDocs] = await Promise.all([
    userIds.length ? db.users.find({ _id: { $in: userIds } }).toArray() : Promise.resolve([]),
    fineLoanIds.length ? db.loans.find({ _id: { $in: fineLoanIds } }, { projection: { bookId: 1 } }).toArray() : Promise.resolve([]),
  ]);
  const fineBookIds = [...new Set(fineLoanDocs.map((l) => l.bookId))];
  const fineBookDocs = fineBookIds.length ? await db.books.find({ _id: { $in: fineBookIds } }, { projection: { title: 1 } }).toArray() : [];

  const userMap = new Map(userDocs.map((u) => [u._id, u]));
  const fineLoanMap = new Map(fineLoanDocs.map((l) => [l._id, l]));
  const fineBookMap = new Map(fineBookDocs.map((b) => [b._id, { id: b._id, title: b.title }]));

  const activeCount = new Map<string, number>();
  const overdueCount = new Map<string, number>();
  const totalCount = new Map<string, number>();
  for (const l of loanDocs) {
    totalCount.set(l.userId, (totalCount.get(l.userId) ?? 0) + 1);
    if (!l.returnedAt) {
      activeCount.set(l.userId, (activeCount.get(l.userId) ?? 0) + 1);
      if (l.dueAt < now) overdueCount.set(l.userId, (overdueCount.get(l.userId) ?? 0) + 1);
    }
  }
  const owedByUser = new Map<string, number>();
  for (const f of openFineDocs) owedByUser.set(f.userId, (owedByUser.get(f.userId) ?? 0) + f.amountCents);

  const roleOrder = { admin: 0, librarian: 1, member: 2 } as const;
  const rows = memberDocs
    .map((m) => {
      const u = userMap.get(m.userId);
      if (!u) return null;
      return {
        id: u._id,
        name: u.name,
        email: u.email,
        image: u.image,
        role: m.role,
        isDemo: u.isDemo,
        joinedAt: m.createdAt,
        active: activeCount.get(u._id) ?? 0,
        overdue: overdueCount.get(u._id) ?? 0,
        total: totalCount.get(u._id) ?? 0,
        owed: owedByUser.get(u._id) ?? 0,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .sort((a, b) => roleOrder[a.role] - roleOrder[b.role] || (a.name ?? a.email).localeCompare(b.name ?? b.email));

  const openFines = openFineDocs.map((f) => {
    const u = userMap.get(f.userId);
    const fl = f.loanId ? fineLoanMap.get(f.loanId) : undefined;
    const fb = fl ? fineBookMap.get(fl.bookId) : undefined;
    return {
      ...fromDoc(f),
      user: { name: u?.name ?? null, email: u?.email ?? "" },
      loan: fb ? { book: fb } : null,
    };
  });
  const totalOwed = openFines.reduce((s, f) => s + f.amountCents, 0);

  return (
    <>
      <PageHeader
        title={t("nav.members")}
        description={`${t("members.description", { library: lib.name })} ${isAdmin ? t("members.rolesNote") : t("members.adminsOnly")}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {canFine && <ChargeFineDialog currency={lib.currency} members={rows.map((r) => ({ id: r.id, name: r.name ?? r.email }))} />}
            {isAdmin && <AddPersonDialog libraryName={lib.name} />}
          </div>
        }
      />

      <div className="mb-6 grid gap-3 md:grid-cols-3">
        {(["admin", "librarian", "member"] as const).map((r) => (
          <div key={r} className="rounded-xl border bg-card p-4">
            <p className="flex items-center gap-2 font-medium">
              <ShieldCheck className="size-4 text-primary" /> {t(`roles.${r}`)}
              <span className="ml-auto text-xs font-normal text-muted-foreground">{rows.filter((x) => x.role === r).length}</span>
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{t(`roleDescriptions.${r}`)}</p>
            <p className="mt-2 flex flex-wrap gap-1">
              {Object.entries(PERMISSIONS)
                .filter(([, roles]) => (roles as readonly string[]).includes(r))
                .map(([p]) => (
                  <code key={p} className="rounded bg-muted px-1.5 py-0.5 text-[0.65rem]">
                    {p}
                  </code>
                ))}
              <code className="rounded bg-muted px-1.5 py-0.5 text-[0.65rem]">{t("members.borrowReview")}</code>
            </p>
          </div>
        ))}
      </div>

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40">
              <TableHead>{t("members.name")}</TableHead>
              <TableHead>{t("members.role")}</TableHead>
              <TableHead className="text-right">{t("books.onLoan")}</TableHead>
              <TableHead className="text-right">{t("members.owes")}</TableHead>
              <TableHead className="hidden text-right sm:table-cell">{t("members.allTime")}</TableHead>
              <TableHead className="hidden md:table-cell">{t("members.joined")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((u) => (
              <TableRow key={u.id}>
                <TableCell>
                  <div className="flex items-center gap-3">
                    <Avatar className="size-8">
                      {u.image && <AvatarImage src={u.image} alt="" />}
                      <AvatarFallback className="bg-accent text-xs text-accent-foreground">{initials(u.name ?? u.email)}</AvatarFallback>
                    </Avatar>
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 truncate font-medium">
                        {u.name ?? "—"}
                        {u.id === me.id && <Badge variant="secondary">{t("bookPage.you")}</Badge>}
                        {u.isDemo && <Badge variant="outline">{t("members.demo")}</Badge>}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">{u.email}</p>
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  {isAdmin && u.id !== me.id ? <RoleSelect userId={u.id} role={u.role} /> : <Badge variant="secondary">{t(`roles.${u.role}`)}</Badge>}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {u.active}
                  {u.overdue > 0 && <span className="ml-2 text-xs font-medium text-destructive">{t("dashboard.overdueCount", { count: u.overdue })}</span>}
                </TableCell>
                <TableCell
                  className={cn(
                    "text-right tabular-nums",
                    u.owed > 0 ? (lib.blockAtCents > 0 && u.owed >= lib.blockAtCents ? "font-medium text-destructive" : "font-medium") : "text-muted-foreground",
                  )}
                >
                  {u.owed > 0 ? m(u.owed) : "—"}
                </TableCell>
                <TableCell className="hidden text-right text-muted-foreground tabular-nums sm:table-cell">{u.total}</TableCell>
                <TableCell className="hidden text-muted-foreground md:table-cell">{date(u.joinedAt, "medium")}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <section className="mt-10 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-xl font-semibold">{t("members.unpaid")}</h2>
            <p className="text-sm text-muted-foreground">
              {t("members.outstanding", { amount: m(totalOwed) })}{" "}
              {lib.finePerDayCents
                ? [
                    t("members.lateFees", { amount: m(lib.finePerDayCents) }),
                    lib.fineGraceDays ? t("members.graceDays", { count: lib.fineGraceDays }) : "",
                    lib.maxFineCents ? t("members.cap", { amount: m(lib.maxFineCents) }) : "",
                  ]
                    .filter(Boolean)
                    .join(" ")
                : t("members.noLateFees")}
              {lib.blockAtCents ? ` ${t("members.blockAt", { amount: m(lib.blockAtCents) })}` : ""}
              {can(me.role, "settings:manage") && (
                <>
                  {" "}
                  <Link href="/settings" className="text-primary hover:underline">
                    {t("members.changeRules")}
                  </Link>
                </>
              )}
            </p>
          </div>
        </div>
        {openFines.length === 0 ? (
          <p className="rounded-xl border bg-card px-4 py-6 text-center text-sm text-muted-foreground">{t("members.nobodyOwes")}</p>
        ) : (
          <div className="overflow-hidden rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40">
                  <TableHead>{t("loansPage.member")}</TableHead>
                  <TableHead>{t("members.for")}</TableHead>
                  <TableHead className="hidden md:table-cell">{t("members.charged")}</TableHead>
                  <TableHead className="text-right">{t("fields.amount")}</TableHead>
                  {canFine && <TableHead className="text-right">{t("members.settle")}</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {openFines.map((f) => (
                  <TableRow key={f.id}>
                    <TableCell className="font-medium">{f.user.name ?? f.user.email}</TableCell>
                    <TableCell className="text-sm">
                      <span>{t(`fineReasons.${f.reason}`)}</span>
                      {f.loan?.book && (
                        <>
                          {" · "}
                          <Link href={`/books/${f.loan.book.id}`} className="text-muted-foreground hover:text-primary">
                            {f.loan.book.title}
                          </Link>
                        </>
                      )}
                      {f.note && <p className="text-xs text-muted-foreground">{f.note}</p>}
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell">{date(f.createdAt)}</TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{m(f.amountCents)}</TableCell>
                    {canFine && (
                      <TableCell>
                        <FineButtons fineId={f.id} />
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </>
  );
}

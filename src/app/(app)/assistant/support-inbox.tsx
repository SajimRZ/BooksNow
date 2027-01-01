"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, MessageSquare, Send } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n/client";
import type { Role } from "@/lib/db/schema";
import { resolveSupportIssue, sendSupportMessage } from "@/lib/actions/support";
import { cn } from "@/lib/utils";

type InboxIssue = {
  id: string;
  userName: string;
  status: "open" | "resolved";
  updatedAt: string;
};

type InboxMessage = {
  id: string;
  senderId: string;
  senderName: string;
  senderRole: Role;
  body: string | null;
  createdAt: string;
};

type SelectedIssue = {
  id: string;
  userName: string;
  status: "open" | "resolved";
  messages: InboxMessage[];
};

export function SupportInbox({
  isStaff,
  currentUserId,
  issues,
  selected,
  startNew,
  initialBody,
}: {
  isStaff: boolean;
  currentUserId: string;
  issues: InboxIssue[];
  selected: SelectedIssue | null;
  startNew: boolean;
  initialBody: string;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const bottomRef = useRef<HTMLDivElement>(null);
  const [body, setBody] = useState(initialBody);
  const [pending, startTransition] = useTransition();
  const canStartIssue = !isStaff && (!selected || startNew);
  const canReply = Boolean(selected && selected.status === "open" && !startNew);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [selected?.id, selected?.messages.length]);

  function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = body.trim();
    if (!text || pending) return;
    startTransition(async () => {
      const result = await sendSupportMessage({
        ...(canStartIssue ? {} : { issueId: selected?.id }),
        body: text,
      });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setBody("");
      const issueId = result.data?.issueId;
      if (issueId) router.push(`/assistant?issue=${encodeURIComponent(issueId)}`);
      router.refresh();
    });
  }

  function resolve(issueId: string) {
    startTransition(async () => {
      const result = await resolveSupportIssue(issueId);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(t("support.resolvedToast"));
      router.refresh();
    });
  }

  return (
    <section className="grid h-[min(760px,calc(100dvh-11rem))] min-h-[32rem] grid-rows-[14rem_minmax(0,1fr)] overflow-hidden rounded-xl border bg-card lg:grid-cols-[19rem_minmax(0,1fr)] lg:grid-rows-1" aria-label={t("support.title")}>
      <aside className="flex min-h-0 flex-col border-b lg:border-r lg:border-b-0">
        <div className="flex items-center justify-between gap-2 border-b p-4">
          <div>
            <h1 className="font-heading text-lg font-semibold">{isStaff ? t("support.queue") : t("support.inbox")}</h1>
            <p className="text-xs text-muted-foreground">{t("support.issueCount", { count: issues.length })}</p>
          </div>
          {!isStaff && issues.length > 0 && !startNew && (
            <Button type="button" size="sm" variant="outline" onClick={() => router.push("/assistant?new=1")}>
              {t("support.newQuestion")}
            </Button>
          )}
        </div>
        <div className="flex-1 overflow-y-auto p-2">
          {issues.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">{isStaff ? t("support.emptyQueue") : t("support.emptyInbox")}</p>
          ) : (
            <ul className="grid gap-1">
              {issues.map((issue) => {
                const active = selected?.id === issue.id;
                return (
                  <li key={issue.id}>
                    <Link
                      href={`/assistant?issue=${encodeURIComponent(issue.id)}`}
                      className={cn(
                        "block rounded-lg px-3 py-3 transition-colors hover:bg-muted",
                        active && "bg-muted",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium">
                          {isStaff ? issue.userName : t("support.yourQuestion")}
                        </span>
                        <Badge variant={issue.status === "open" ? "default" : "secondary"}>
                          {t(`support.status.${issue.status}`)}
                        </Badge>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {t("support.updatedAt", { date: issue.updatedAt })}
                      </p>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>

      <div className="flex min-h-0 min-w-0 flex-col">
        {selected && !startNew ? (
          <>
            <header className="flex items-center justify-between gap-3 border-b p-4">
              <div className="min-w-0">
                <h2 className="truncate font-semibold">
                  {isStaff ? selected.userName : t("support.conversationTitle")}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {t("support.issueNumber", { id: selected.id.slice(0, 8) })}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Badge variant={selected.status === "open" ? "default" : "secondary"}>
                  {t(`support.status.${selected.status}`)}
                </Badge>
                {isStaff && selected.status === "open" && (
                  <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => resolve(selected.id)}>
                    <Check /> {t("support.resolve")}
                  </Button>
                )}
              </div>
            </header>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-6" aria-live="polite">
              {selected.messages.map((message) => {
                const mine = message.senderId === currentUserId;
                return (
                  <div key={message.id} className={cn("flex", mine ? "justify-end" : "justify-start")}>
                    <div className={cn("max-w-[85%] rounded-2xl px-4 py-3", mine ? "bg-primary text-primary-foreground" : "bg-muted")}>
                      <div className="mb-1 flex flex-wrap items-center gap-x-2 text-xs opacity-75">
                        <span>{mine ? t("support.you") : message.senderName}</span>
                        <span>{t(`roles.${message.senderRole}`)}</span>
                        <time>{message.createdAt}</time>
                      </div>
                      <p className="whitespace-pre-wrap break-words text-sm">
                        {message.body ?? t("support.legacyMessageUnavailable")}
                      </p>
                    </div>
                  </div>
                );
              })}
              <div ref={bottomRef} />
            </div>
            {canReply ? (
              <form onSubmit={send} className="flex items-end gap-2 border-t p-3 sm:p-4">
                <Textarea
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder={t("support.messagePlaceholder")}
                  maxLength={2000}
                  rows={2}
                  aria-label={t("support.messagePlaceholder")}
                  className="max-h-36 resize-y"
                />
                <Button type="submit" size="icon" aria-label={t("support.send")} disabled={pending || !body.trim()}>
                  <Send />
                </Button>
              </form>
            ) : (
              <div className="border-t p-4 text-sm text-muted-foreground">
                {t("support.closedConversation")}
              </div>
            )}
          </>
        ) : canStartIssue ? (
          <>
            <header className="border-b p-4">
              <h2 className="font-semibold">{t("support.newQuestion")}</h2>
              <p className="text-sm text-muted-foreground">{t("support.newQuestionHelp")}</p>
            </header>
            <div className="flex flex-1 items-center justify-center p-6 text-center">
              <div className="max-w-sm">
                <MessageSquare className="mx-auto mb-3 size-8 text-primary" />
                <p className="font-medium">{t("support.librarianChat")}</p>
                <p className="mt-1 text-sm text-muted-foreground">{t("support.privateNotice")}</p>
              </div>
            </div>
            <form onSubmit={send} className="flex items-end gap-2 border-t p-3 sm:p-4">
              <Textarea
                value={body}
                onChange={(event) => setBody(event.target.value)}
                placeholder={t("support.messagePlaceholder")}
                maxLength={2000}
                rows={2}
                aria-label={t("support.messagePlaceholder")}
                className="max-h-36 resize-y"
              />
              <Button type="submit" size="icon" aria-label={t("support.send")} disabled={pending || !body.trim()}>
                <Send />
              </Button>
            </form>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
            <MessageSquare className="mb-3 size-8 text-primary" />
            <p className="font-medium">{t("support.selectIssue")}</p>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">{t("support.queueHelp")}</p>
          </div>
        )}
      </div>
    </section>
  );
}

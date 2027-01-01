import { getDb } from "@/lib/db/client";
import { decryptSupportMessage } from "@/lib/support-crypto";
import { getSupportEccKeyring } from "@/lib/support-key-management";
import { requireUser } from "@/lib/session";
import { can } from "@/lib/permissions";
import { supportIssueQuery } from "@/lib/support-access";
import { SupportInbox } from "./support-inbox";
import { getI18n } from "@/i18n/server";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("support.title") };
}

export default async function AssistantPage({ searchParams }: PageProps<"/assistant">) {
  const user = await requireUser();
  const { issue: requestedIssueId, new: newQuery, q } = await searchParams;
  const staff = can(user.role, "support:manage");
  const db = await getDb();
  const i18n = await getI18n();
  const issueDocs = await db.supportIssues
    .find(supportIssueQuery({ userId: user.id, libraryId: user.library.id, role: user.role }))
    .sort({ updatedAt: -1 })
    .toArray();
  const selectedIssue =
    requestedIssueId && typeof requestedIssueId === "string"
      ? issueDocs.find((issue) => issue._id === requestedIssueId)
      : !staff && newQuery !== "1" && typeof q !== "string"
        ? issueDocs[0]
        : undefined;
  const messageDocs = selectedIssue
    ? await db.supportMessages
        .find({ libraryId: user.library.id, issueId: selectedIssue._id })
        .sort({ createdAt: 1 })
        .toArray()
    : [];
  const supportKeyring = messageDocs.some((message) => message.envelope.version !== 1)
    ? await getSupportEccKeyring()
    : null;
  const userIds = [
    ...new Set([
      ...issueDocs.map((issue) => issue.userId),
      ...messageDocs.map((message) => message.senderId),
    ]),
  ];
  const userDocs = userIds.length
    ? await db.users.find({ _id: { $in: userIds } }).toArray()
    : [];
  const userNames = new Map(userDocs.map((account) => [account._id, account.name ?? "Reader"]));
  const issues = issueDocs.map((issue) => ({
    id: issue._id,
    userName: userNames.get(issue.userId) ?? "Reader",
    status: issue.status,
    updatedAt: issue.updatedAt.toISOString(),
  }));
  const selected = selectedIssue
    ? {
        id: selectedIssue._id,
        userName: userNames.get(selectedIssue.userId) ?? "Reader",
        status: selectedIssue.status,
        messages: messageDocs.map((message) => {
          let body: string | null = null;
          if (message.envelope.version !== 1) {
            if (!supportKeyring) {
              throw new Error("Support ECC keyring was not loaded for an encrypted message.");
            }
            body = decryptSupportMessage(
              message.envelope,
              {
                libraryId: message.libraryId,
                issueId: message.issueId,
                messageId: message._id,
                senderId: message.senderId,
                issueOwnerId: selectedIssue.userId,
                senderRole: message.senderRole,
                createdAt: message.createdAt,
              },
              supportKeyring,
            );
          }
          return {
            id: message._id,
            senderId: message.senderId,
            senderName: userNames.get(message.senderId) ?? "Reader",
            senderRole: message.senderRole,
            body,
            createdAt: i18n.date(message.createdAt, "dateTime"),
          };
        }),
      }
    : null;

  return (
    <SupportInbox
      key={selected?.id ?? `new:${typeof q === "string" ? q : ""}`}
      isStaff={staff}
      currentUserId={user.id}
      issues={issues}
      selected={selected}
      startNew={!staff && (newQuery === "1" || typeof q === "string")}
      initialBody={!staff && typeof q === "string" ? q.slice(0, 2000) : ""}
    />
  );
}

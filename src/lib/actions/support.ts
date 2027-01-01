"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb, newId } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { encryptSupportMessage } from "@/lib/support-crypto";
import {
  getSupportEccKeyring,
  SupportEccKeyConfigurationError,
  type SupportEccKeyring,
} from "@/lib/support-key-management";
import { can } from "@/lib/permissions";
import { canReadSupportIssue } from "@/lib/support-access";
import { authorize } from "@/lib/session";
import { run } from "./result";

const messageInput = z.object({
  issueId: z.string().uuid().optional(),
  body: z.string().trim().min(1).max(2000),
});

export async function sendSupportMessage(input: z.input<typeof messageInput>) {
  return run(async () => {
    const user = await authorize();
    const data = messageInput.parse(input);
    const db = await getDb();
    const staff = can(user.role, "support:manage");
    const now = new Date();
    let issueId = data.issueId;
    let issueOwnerId = user.id;
    let isNewIssue = false;

    if (issueId) {
      const issue = await db.supportIssues.findOne({
        _id: issueId,
        libraryId: user.library.id,
      });
      if (!issue || !canReadSupportIssue(
        { userId: user.id, libraryId: user.library.id, role: user.role },
        issue,
      )) {
        throw new AppError("errors.supportIssueUnavailable");
      }
      if (issue.status !== "open") throw new AppError("errors.supportIssueClosed");
      issueOwnerId = issue.userId;
    } else {
      if (staff) throw new AppError("errors.supportMemberOnly");
      issueId = newId();
      isNewIssue = true;
    }

    const messageId = newId();
    const context = {
      libraryId: user.library.id,
      issueId,
      messageId,
      senderId: user.id,
      issueOwnerId,
      senderRole: user.role,
      createdAt: now,
    };
    let keyring: SupportEccKeyring;
    try {
      keyring = await getSupportEccKeyring();
    } catch (error) {
      if (error instanceof SupportEccKeyConfigurationError) {
        throw new AppError("errors.supportChatNotConfigured");
      }
      throw error;
    }
    const envelope = encryptSupportMessage(data.body, context, keyring);

    if (isNewIssue) {
      await db.supportIssues.insertOne({
        _id: issueId,
        libraryId: user.library.id,
        userId: user.id,
        status: "open",
        createdAt: now,
        updatedAt: now,
        resolvedAt: null,
      });
    }

    await db.supportMessages.insertOne({
      _id: messageId,
      libraryId: user.library.id,
      issueId,
      senderId: user.id,
      senderRole: user.role,
      envelope,
      createdAt: now,
    });
    if (data.issueId) {
      await db.supportIssues.updateOne(
        { _id: issueId, libraryId: user.library.id, status: "open" },
        { $set: { updatedAt: now } },
      );
    }

    revalidatePath("/assistant");
    return { data: { issueId } };
  });
}

export async function resolveSupportIssue(issueId: string) {
  return run(async () => {
    const user = await authorize("support:manage");
    const validatedId = z.string().uuid().parse(issueId);
    const db = await getDb();
    const issue = await db.supportIssues.findOne({
      _id: validatedId,
      libraryId: user.library.id,
    });
    if (!issue) throw new AppError("errors.supportIssueUnavailable");

    if (issue.status === "open") {
      const now = new Date();
      await db.supportIssues.updateOne(
        { _id: validatedId, libraryId: user.library.id, status: "open" },
        { $set: { status: "resolved", resolvedAt: now, updatedAt: now } },
      );
    }
    revalidatePath("/assistant");
    return {};
  });
}

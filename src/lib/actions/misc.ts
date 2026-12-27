"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb, newId } from "@/lib/db/client";
import { ROLE_VALUES, fromDoc } from "@/lib/db/schema";
import { LibraryError } from "@/lib/library";
import { authorize } from "@/lib/session";
import { personInput } from "@/lib/validation";
import { getI18n } from "@/i18n/server";
import { activityText, keyParam } from "@/i18n/stored";
import { run } from "./result";

const reviewInput = z.object({
  bookId: z.string().uuid(),
  rating: z.number().int().min(1, "validation.rating").max(5),
  body: z.string().trim().max(2000).optional(),
});

export async function saveReview(input: z.input<typeof reviewInput>) {
  return run(async () => {
    const user = await authorize();
    const data = reviewInput.parse(input);
    const db = await getDb();
    const book = await db.books.findOne({ _id: data.bookId, libraryId: user.library.id });
    if (!book) throw new LibraryError("errors.bookNotFound");
    await db.reviews.updateOne(
      { bookId: data.bookId, userId: user.id },
      {
        $set: { rating: data.rating, body: data.body || null, createdAt: new Date() },
        $setOnInsert: { _id: newId(), bookId: data.bookId, userId: user.id },
      },
      { upsert: true },
    );
    revalidatePath(`/books/${data.bookId}`);
    const { t } = await getI18n();
    return { message: t("actions.reviewSaved") };
  });
}

export async function deleteReview(reviewId: string) {
  return run(async () => {
    const user = await authorize();
    const db = await getDb();
    const review = await db.reviews.findOne({ _id: reviewId });
    if (!review) throw new LibraryError("errors.reviewNotFound");
    const book = await db.books.findOne({ _id: review.bookId }, { projection: { libraryId: 1 } });
    if (!book || book.libraryId !== user.library.id) throw new LibraryError("errors.reviewNotFound");
    if (review.userId !== user.id && user.role === "member") throw new LibraryError("errors.reviewOwn");
    await db.reviews.deleteOne({ _id: reviewId });
    revalidatePath(`/books/${review.bookId}`);
    const { t } = await getI18n();
    return { message: t("actions.reviewRemoved") };
  });
}

/** Changes someone's role in the current library only. */
export async function setUserRole(userId: string, role: string) {
  return run(async () => {
    const admin = await authorize("users:manage");
    const parsed = z.enum(ROLE_VALUES).parse(role);
    if (userId === admin.id) throw new LibraryError("errors.ownRole");
    const db = await getDb();
    const updated = await db.memberships.findOneAndUpdate(
      { libraryId: admin.library.id, userId },
      { $set: { role: parsed } },
    );
    if (!updated) throw new LibraryError("errors.notMember");
    const person = await db.users.findOne({ _id: userId }, { projection: { name: 1, email: 1 } });
    const who = person?.name ?? person?.email ?? "Member";
    await db.activity.insertOne({
      _id: newId(),
      libraryId: admin.library.id,
      actorId: admin.id,
      action: "user.role",
      bookId: null,
      subjectUserId: userId,
      ...activityText("activity.userRole", { member: admin.name, person: who, role: keyParam(`roles.${parsed}`) }),
      createdAt: new Date(),
    });
    revalidatePath("/members");
    const { t } = await getI18n();
    return { message: t("actions.roleChanged", { person: who, role: t(`roles.${parsed}`), library: admin.library.name }) };
  });
}

/**
 * Adds a person to the current library. If they don't have an account yet, a member record is
 * created for their email, so staff can lend to them at the desk.
 */
export async function addPerson(input: z.input<typeof personInput>) {
  return run(async () => {
    const admin = await authorize("users:manage");
    const data = personInput.parse(input);
    const db = await getDb();
    let person = fromDoc(await db.users.findOne({ email: data.email }));
    if (!person) {
      const doc = {
        _id: newId(),
        email: data.email,
        name: data.name,
        image: null,
        passwordHash: null,
        isDemo: false,
        lastSeenAt: null,
        createdAt: new Date(),
      };
      await db.users.insertOne(doc);
      person = fromDoc(doc);
    }
    const existing = await db.memberships.findOne({ libraryId: admin.library.id, userId: person.id });
    if (existing) throw new LibraryError(`errors.alreadyRole.${existing.role}`, { person: person.name ?? person.email });
    const now = new Date();
    await db.memberships.insertOne({
      _id: newId(),
      libraryId: admin.library.id,
      userId: person.id,
      role: data.role,
      createdAt: now,
    });
    await db.activity.insertOne({
      _id: newId(),
      libraryId: admin.library.id,
      actorId: admin.id,
      action: "user.join",
      bookId: null,
      subjectUserId: person.id,
      ...activityText("activity.userJoin", { member: admin.name, person: person.name ?? person.email, role: keyParam(`roles.${data.role}`) }),
      createdAt: now,
    });
    revalidatePath("/members");
    const { t } = await getI18n();
    return { message: t("actions.personAdded", { person: person.name ?? person.email, role: t(`roles.${data.role}`) }) };
  });
}

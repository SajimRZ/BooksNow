"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb, newId } from "@/lib/db/client";
import { COPY_CONDITION_VALUES, COPY_STATUS_VALUES, fromDoc, type Book, type StoredDoc } from "@/lib/db/schema";
import { addCopies, LibraryError, updateCopy } from "@/lib/library";
import { authorize } from "@/lib/session";
import { bookInput, type BookInput } from "@/lib/validation";
import { parseCsv } from "@/lib/csv";
import { getI18n } from "@/i18n/server";
import { activityText } from "@/i18n/stored";
import { translateIssue } from "@/i18n/issues";
import { run } from "./result";

async function ownBook(libraryId: string, id: string) {
  const db = await getDb();
  const book = fromDoc(await db.books.findOne({ _id: id, libraryId }));
  if (!book) throw new LibraryError("errors.bookNotFound");
  return book;
}

export async function createBook(input: BookInput) {
  return run(async () => {
    const user = await authorize("books:manage");
    const { copies: count, ...data } = bookInput.parse(input);
    const db = await getDb();
    const now = new Date();
    const doc: StoredDoc<Book> = {
      _id: newId(),
      ...data,
      libraryId: user.library.id,
      createdById: user.id,
      createdAt: now,
      updatedAt: now,
    };
    await db.books.insertOne(doc);
    await db.activity.insertOne({
      _id: newId(),
      libraryId: user.library.id,
      actorId: user.id,
      action: "book.create",
      bookId: doc._id,
      subjectUserId: null,
      ...activityText("activity.bookCreate", { member: user.name, title: doc.title }),
      createdAt: now,
    });
    await addCopies({ libraryId: user.library.id, bookId: doc._id, count, condition: "new", actorId: null });
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return { message: t("actions.bookAdded", { title: doc.title, count }), data: { id: doc._id } };
  });
}

export async function updateBook(id: string, input: BookInput) {
  return run(async () => {
    const user = await authorize("books:manage");
    await ownBook(user.library.id, id);
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { copies: _ignored, ...data } = bookInput.parse(input);
    const db = await getDb();
    const now = new Date();
    const updated = await db.books.findOneAndUpdate(
      { _id: id, libraryId: user.library.id },
      { $set: { ...data, updatedAt: now } },
      { returnDocument: "after" },
    );
    if (!updated) throw new LibraryError("errors.bookNotFound");
    await db.activity.insertOne({
      _id: newId(),
      libraryId: user.library.id,
      actorId: user.id,
      action: "book.update",
      bookId: id,
      subjectUserId: null,
      ...activityText("activity.bookUpdate", { member: user.name, title: updated.title }),
      createdAt: now,
    });
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return { message: t("actions.changesSaved"), data: { id } };
  });
}

export async function deleteBook(id: string) {
  return run(async () => {
    const user = await authorize("books:manage");
    const book = await ownBook(user.library.id, id);
    const db = await getDb();
    const out = await db.loans.findOne({ bookId: id, returnedAt: null });
    if (out) throw new LibraryError("errors.deleteOnLoan");
    await Promise.all([
      db.books.deleteOne({ _id: id }),
      db.copies.deleteMany({ bookId: id }),
      db.loans.deleteMany({ bookId: id }),
      db.holds.deleteMany({ bookId: id }),
      db.reviews.deleteMany({ bookId: id }),
      db.activity.updateMany({ bookId: id }, { $set: { bookId: null } }),
    ]);
    await db.activity.insertOne({
      _id: newId(),
      libraryId: user.library.id,
      actorId: user.id,
      action: "book.delete",
      bookId: null,
      subjectUserId: null,
      ...activityText("activity.bookDelete", { member: user.name, title: book.title }),
      createdAt: new Date(),
    });
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return { message: t("actions.bookDeleted", { title: book.title }) };
  });
}

export async function addCopiesToBook(bookId: string, count: number, condition: string) {
  return run(async () => {
    const user = await authorize("books:manage");
    const res = await addCopies({
      libraryId: user.library.id,
      bookId,
      count: Number(count),
      condition: z.enum(COPY_CONDITION_VALUES).parse(condition),
      actorId: user.id,
    });
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return {
      message:
        res.barcodes.length === 1
          ? t("actions.copyAdded", { barcode: res.barcodes[0] })
          : t("actions.copiesAdded", { first: res.barcodes[0], last: res.barcodes.at(-1) }),
    };
  });
}

const copyPatch = z.object({
  condition: z.enum(COPY_CONDITION_VALUES).optional(),
  status: z.enum(COPY_STATUS_VALUES).optional(),
  note: z.string().trim().max(300).nullable().optional(),
});

export async function editCopy(copyId: string, patch: z.input<typeof copyPatch>) {
  return run(async () => {
    const user = await authorize("books:manage");
    const data = copyPatch.parse(patch);
    const res = await updateCopy({ libraryId: user.library.id, copyId, ...data, actorId: user.id });
    revalidatePath("/", "layout");
    const { t, tk } = await getI18n();
    return { message: res.what === "unchanged" ? t("actions.noChanges") : tk(`activity.copyUpdate.${res.what}`, { barcode: res.barcode, title: res.title, condition: data.condition ? tk(`conditions.${data.condition}`) : "" }) };
  });
}

const CSV_COLUMNS: Record<string, keyof BookInput> = {
  title: "title",
  author: "author",
  isbn: "isbn",
  genre: "genre",
  tags: "tags",
  year: "publishedYear",
  published_year: "publishedYear",
  publishedyear: "publishedYear",
  publisher: "publisher",
  pages: "pages",
  language: "language",
  description: "description",
  cover_url: "coverUrl",
  coverurl: "coverUrl",
  copies: "copies",
  total_copies: "copies",
  totalcopies: "copies",
  location: "location",
  shelf: "location",
};

export async function importBooksCsv(csv: string) {
  return run(async () => {
    const user = await authorize("books:manage");
    const i18n = await getI18n();
    const { t } = i18n;
    const rows = parseCsv(csv);
    if (rows.length < 2) throw new LibraryError("errors.csvEmpty");
    const header = rows[0].map((h) => CSV_COLUMNS[h.trim().toLowerCase().replace(/\s+/g, "_")]);
    if (!header.includes("title") || !header.includes("author")) {
      throw new LibraryError("errors.csvHeader");
    }

    const valid: ReturnType<typeof bookInput.parse>[] = [];
    const errors: string[] = [];
    rows.slice(1).forEach((cells, i) => {
      if (cells.every((c) => !c.trim())) return;
      const record: Record<string, string> = { copies: "1" };
      header.forEach((key, j) => {
        if (key && cells[j]?.trim()) record[key] = key === "tags" ? cells[j].replace(/;/g, ",") : cells[j];
      });
      const parsed = bookInput.safeParse(record);
      if (parsed.success) valid.push(parsed.data);
      else {
        const msg = parsed.error.issues[0]?.message ?? "";
        errors.push(t("actions.csvRow", { row: i + 2, error: translateIssue(i18n, msg) }));
      }
    });
    if (!valid.length) {
      if (errors[0]) throw new LibraryError("errors.csvRowError", { error: errors[0] });
      throw new LibraryError("errors.csvNoRows");
    }
    if (valid.length > 500) throw new LibraryError("errors.csvTooMany");

    const db = await getDb();
    const now = new Date();
    const docs: StoredDoc<Book>[] = valid.map((item) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { copies: _c, ...b } = item;
      return {
        _id: newId(),
        ...b,
        libraryId: user.library.id,
        createdById: user.id,
        createdAt: now,
        updatedAt: now,
      };
    });
    await db.books.insertMany(docs);
    let copyCount = 0;
    for (const [i, doc] of docs.entries()) {
      await addCopies({ libraryId: user.library.id, bookId: doc._id, count: valid[i].copies, condition: "new", actorId: null });
      copyCount += valid[i].copies;
    }
    await db.activity.insertOne({
      _id: newId(),
      libraryId: user.library.id,
      actorId: user.id,
      action: "book.import",
      bookId: null,
      subjectUserId: null,
      ...activityText("activity.bookImport", { member: user.name, count: valid.length, copies: copyCount }),
      createdAt: now,
    });
    revalidatePath("/", "layout");
    const imported = t("actions.imported", { count: valid.length, copies: copyCount });
    return { message: errors.length ? t("actions.importedSkipped", { message: imported, count: errors.length, errors: errors.slice(0, 2).join("; ") }) : imported };
  });
}

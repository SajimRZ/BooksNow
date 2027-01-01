import { describe, expect, it } from "vitest";
import { RsaProtectedDocumentStore } from "@/lib/db/supabase-store";
import {
  decryptSensitiveDocument,
  encryptSensitiveDocument,
  isRsaProtectedDocument,
  reencryptSensitiveDocumentForKey,
  RSA_PROTECTED_COLLECTIONS,
  verifySensitiveDocumentVersion,
} from "@/lib/sensitive-record-encryption";
import {
  decryptVersionedText,
  encryptVersionedText,
  generateRsaKeyPair,
  type UserEncryptionKeyring,
} from "@/lib/user-encryption";

function createKeyring(): UserEncryptionKeyring {
  const key = generateRsaKeyPair(256);
  return { activeVersion: "rsa-v1", legacyVersion: "rsa-v1", keys: new Map([["rsa-v1", key]]) };
}

function getEnvelope(value: unknown): {
  payload: string;
  lookup: Record<string, string>;
  fields?: Record<string, string | null>;
} {
  if (!isRsaProtectedDocument(value)) throw new Error("Expected an RSA-protected document.");
  return value._rsaProtected;
}

function createRawStore(initial: Array<{ collection: string; document: Record<string, unknown> & { _id: string } }> = []) {
  const rows = new Map<string, Array<{
    id: string;
    document: Record<string, unknown> & { _id: string };
    revision: number;
  }>>();
  for (const { collection, document } of initial) {
    const collectionRows = rows.get(collection) ?? [];
    collectionRows.push({ id: document._id, document, revision: 0 });
    rows.set(collection, collectionRows);
  }
  return {
    async list(collection: string) {
      return (rows.get(collection) ?? []).map((row) => structuredClone(row));
    },
    async insert(collection: string, documents: Array<Record<string, unknown> & { _id: string }>) {
      const collectionRows = rows.get(collection) ?? [];
      collectionRows.push(...documents.map((document) => ({ id: document._id, document, revision: 0 })));
      rows.set(collection, collectionRows);
    },
    async update(
      collection: string,
      row: { id: string; revision: number },
      document: Record<string, unknown> & { _id: string },
    ) {
      const current = (rows.get(collection) ?? []).find((candidate) => candidate.id === row.id);
      if (!current || current.revision !== row.revision) return false;
      current.document = document;
      current.revision++;
      return true;
    },
    async delete() {
      return true;
    },
    async clear(collection: string) {
      rows.delete(collection);
    },
  };
}

describe("sensitive record encryption", () => {
  it("encrypts every field in approved collections and retains encrypted lookup values", () => {
    const keyring = createKeyring();
    const review = {
      _id: "review-1",
      bookId: "book-1",
      userId: "user-1",
      rating: 5,
      body: "A private reading opinion",
      createdAt: new Date("2027-01-01T00:00:00.000Z"),
    };

    const stored = encryptSensitiveDocument("reviews", review, keyring);

    expect(isRsaProtectedDocument(stored)).toBe(true);
    expect(Object.keys(stored)).toEqual(["_id", "_rsaProtected"]);
    expect(JSON.stringify(stored)).not.toContain(review.bookId);
    expect(JSON.stringify(stored)).not.toContain(review.userId);
    expect(JSON.stringify(stored)).not.toContain(review.body);
    const envelope = getEnvelope(stored);
    expect(envelope.lookup.bookId).toMatch(/^rsa-v1:/);
    expect(envelope.fields?.bookId).toMatch(/^rsa-v1:/);
    const rating = envelope.fields?.rating;
    if (typeof rating !== "string") throw new Error("Expected an encrypted rating column value.");
    expect(JSON.parse(decryptVersionedText(rating, keyring))).toBe(review.rating);
    expect(envelope.fields?.createdAt).toMatch(/^rsa-v1:/);
    expect(decryptSensitiveDocument("reviews", stored, keyring)).toMatchObject({
      ...review,
      createdAt: review.createdAt.toISOString(),
    });
  });

  it("leaves unapproved public collections unchanged", () => {
    const keyring = createKeyring();
    const book = { _id: "book-1", title: "Public title" };

    expect(RSA_PROTECTED_COLLECTIONS).not.toContain("books");
    expect(encryptSensitiveDocument("books", book, keyring)).toBe(book);
  });

  it("encrypts writes, decrypts reads, and backfills existing sensitive records", async () => {
    const keyring = createKeyring();
    const loan = {
      _id: "loan-1",
      userId: "user-1",
      bookId: "book-1",
      copyId: "copy-1",
      returnedAt: null,
      borrowedAt: new Date("2027-01-01T00:00:00.000Z"),
    };
    const raw = createRawStore([{ collection: "loans", document: { ...loan, _id: "legacy-loan" } }]);
    const store = new RsaProtectedDocumentStore(raw, keyring);

    await expect(store.encryptExistingDocuments()).resolves.toBe(1);
    await expect(store.encryptExistingDocuments()).resolves.toBe(0);
    await store.insert("loans", [loan]);

    const stored = await raw.list("loans");
    expect(stored).toHaveLength(2);
    expect(stored.every((row) => isRsaProtectedDocument(row.document))).toBe(true);
    expect(JSON.stringify(stored)).not.toContain("user-1");
    await expect(store.list("loans")).resolves.toMatchObject([
      { document: { _id: "legacy-loan", userId: "user-1" } },
      { document: { _id: "loan-1", userId: "user-1", borrowedAt: loan.borrowedAt } },
    ]);
  });

  it("upgrades older envelope-only records to per-field ciphertext idempotently", async () => {
    const keyring = createKeyring();
    const user = { _id: "user-1", email: "reader@example.com", name: "Reader", isDemo: false };
    const encrypted = encryptSensitiveDocument("users", user, keyring);
    const envelope = getEnvelope(encrypted);
    const oldEnvelope = {
      _id: user._id,
      _rsaProtected: { payload: envelope.payload, lookup: envelope.lookup },
    };
    const raw = createRawStore([{ collection: "users", document: oldEnvelope }]);
    const store = new RsaProtectedDocumentStore(raw, keyring);

    await expect(store.encryptExistingDocuments()).resolves.toBe(1);
    await expect(store.encryptExistingDocuments()).resolves.toBe(0);

    const migrated = await raw.list("users");
    const migratedEnvelope = getEnvelope(migrated[0].document);
    expect(migratedEnvelope.fields?.email).toMatch(/^rsa-v1:/);
    expect(migratedEnvelope.fields?.name).toMatch(/^rsa-v1:/);
    expect(migratedEnvelope.fields?.image).toBeNull();
    await expect(store.list("users")).resolves.toMatchObject([
      { document: { _id: "user-1", email: "reader@example.com", name: "Reader" } },
    ]);
  });

  it("rotates the outer payload, encrypted email, and review body together", () => {
    const oldKey = generateRsaKeyPair(256);
    const nextKey = generateRsaKeyPair(256);
    const keyring: UserEncryptionKeyring = {
      activeVersion: "rsa-v1",
      legacyVersion: "rsa-v1",
      keys: new Map([["rsa-v1", oldKey], ["rsa-v2", nextKey]]),
    };
    const user = {
      _id: "user-1",
      email: encryptVersionedText("reader@example.com", keyring),
      name: encryptVersionedText("Reader", keyring),
      passwordHash: "salt:rounds:hash",
    };
    const review = {
      _id: "review-1",
      bookId: "book-1",
      userId: "user-1",
      rating: 4,
      body: encryptVersionedText("Review text", keyring),
    };

    const encryptedUser = encryptSensitiveDocument("users", user, keyring);
    const encryptedReview = encryptSensitiveDocument("reviews", review, keyring);
    const rotatedUser = reencryptSensitiveDocumentForKey("users", encryptedUser, keyring, "rsa-v2");
    const rotatedReview = reencryptSensitiveDocumentForKey("reviews", encryptedReview, keyring, "rsa-v2");
    const targetKeyring = { ...keyring, activeVersion: "rsa-v2" };

    if (!rotatedUser || !rotatedReview) throw new Error("Expected records to rotate.");
    expect(getEnvelope(rotatedUser).payload).toMatch(/^rsa-v2:/);
    expect(getEnvelope(rotatedUser).lookup.email).toMatch(/^rsa-v2:/);
    expect(getEnvelope(rotatedUser).fields?.email).toMatch(/^rsa-v2:/);
    expect(getEnvelope(rotatedReview).payload).toMatch(/^rsa-v2:/);
    expect(getEnvelope(rotatedReview).fields?.body).toMatch(/^rsa-v2:/);
    verifySensitiveDocumentVersion("users", rotatedUser, targetKeyring, "rsa-v2");
    verifySensitiveDocumentVersion("reviews", rotatedReview, targetKeyring, "rsa-v2");
    expect(decryptSensitiveDocument("users", rotatedUser, targetKeyring).passwordHash).toBe("salt:rounds:hash");
    expect(decryptVersionedText(decryptSensitiveDocument("reviews", rotatedReview, targetKeyring).body as string, targetKeyring))
      .toBe("Review text");
    expect(reencryptSensitiveDocumentForKey("reviews", rotatedReview, keyring, "rsa-v2")).toBeNull();
  });
});

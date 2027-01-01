import { describe, expect, it } from "vitest";
import {
  decryptVersionedText,
  encryptVersionedText,
  generateRsaKeyPair,
  type UserEncryptionKeyring,
} from "@/lib/user-encryption";
import {
  encryptExistingReviewBodies,
  protectReviewCollection,
  reencryptReviewBodyForKey,
} from "@/lib/review-encryption";

type TestReview = Record<string, unknown> & { _id: string };

function createReviewCollection(initial: TestReview[] = []) {
  const stored = initial;
  const matches = (document: TestReview, query: Record<string, unknown>) =>
    Object.entries(query).every(([field, value]) => document[field] === value);
  return {
    stored,
    async insertOne(document: TestReview) {
      stored.push(document);
    },
    async insertMany(documents: TestReview[]) {
      stored.push(...documents);
    },
    findOne(query: Record<string, unknown>) {
      return stored.find((document) => matches(document, query)) ?? null;
    },
    find(query: Record<string, unknown>) {
      const documents = stored.filter((document) => matches(document, query));
      const cursor = {
        sort(order: Record<string, unknown>) {
          void order;
          return cursor;
        },
        async toArray() {
          return documents;
        },
        async next() {
          return documents[0] ?? null;
        },
      };
      return cursor;
    },
    async updateOne(
      query: Record<string, unknown>,
      update: { $set?: Record<string, unknown>; $setOnInsert?: Record<string, unknown> },
      options: { upsert?: boolean } = {},
    ) {
      const document = stored.find((candidate) => matches(candidate, query));
      if (document) {
        if (update.$set) Object.assign(document, update.$set);
        return { matchedCount: 1 };
      }
      if (options.upsert) {
        stored.push({ ...update.$setOnInsert, ...update.$set } as TestReview);
      }
      return { matchedCount: 0 };
    },
  };
}

function keyring(activeVersion = "rsa-v1", keys = new Map([[activeVersion, generateRsaKeyPair(256)]])): UserEncryptionKeyring {
  return { activeVersion, legacyVersion: "rsa-v1", keys };
}

describe("review body encryption", () => {
  it("encrypts review upserts and decrypts individual and list reads", async () => {
    const activeKeyring = keyring();
    const raw = createReviewCollection();
    const reviews = protectReviewCollection(raw, activeKeyring);
    const review = {
      _id: "review-1",
      bookId: "book-1",
      userId: "user-1",
      rating: 5,
      body: "A thoughtful review",
      createdAt: new Date("2027-01-01T00:00:00Z"),
    };

    await reviews.updateOne(
      { bookId: review.bookId, userId: review.userId },
      {
        $set: { rating: review.rating, body: review.body, createdAt: review.createdAt },
        $setOnInsert: { _id: review._id, bookId: review.bookId, userId: review.userId },
      },
      { upsert: true },
    );

    expect(raw.stored[0].body).toMatch(/^rsa-v1:/);
    expect(raw.stored[0].body).not.toBe(review.body);
    expect(await reviews.findOne({ _id: review._id })).toMatchObject(review);
    await expect(reviews.find({ bookId: review.bookId }).sort({ createdAt: -1 }).toArray()).resolves.toMatchObject([
      review,
    ]);

    await reviews.updateOne(
      { bookId: review.bookId, userId: review.userId },
      { $set: { body: "An edited review", rating: 4 } },
    );
    expect(raw.stored[0].body).not.toBe("An edited review");
    await expect(reviews.findOne({ _id: review._id })).resolves.toMatchObject({
      ...review,
      body: "An edited review",
      rating: 4,
    });
  });

  it("encrypts existing plaintext bodies once and leaves them readable through the adapter", async () => {
    const activeKeyring = keyring();
    const raw = createReviewCollection([{ _id: "legacy-review", rating: 4, body: "Existing review" }]);

    await expect(encryptExistingReviewBodies(raw, activeKeyring)).resolves.toBe(1);
    expect(raw.stored[0].body).toMatch(/^rsa-v1:/);
    await expect(encryptExistingReviewBodies(raw, activeKeyring)).resolves.toBe(0);
    await expect(protectReviewCollection(raw, activeKeyring).findOne({ _id: "legacy-review" }))
      .resolves.toMatchObject({ body: "Existing review", rating: 4 });
  });

  it("re-encrypts review bodies for a new key and resumes idempotently", () => {
    const oldKey = generateRsaKeyPair(256);
    const nextKey = generateRsaKeyPair(256);
    const rotationKeyring: UserEncryptionKeyring = {
      activeVersion: "rsa-v1",
      legacyVersion: "rsa-v1",
      keys: new Map([["rsa-v1", oldKey], ["rsa-v2", nextKey]]),
    };
    const oldCiphertext = encryptVersionedText("Review across key versions", rotationKeyring);
    const rotated = reencryptReviewBodyForKey(oldCiphertext, rotationKeyring, "rsa-v2");

    expect(rotated).toMatch(/^rsa-v2:/);
    expect(decryptVersionedText(rotated!, {
      activeVersion: "rsa-v2",
      legacyVersion: "rsa-v1",
      keys: new Map([["rsa-v2", nextKey]]),
    })).toBe("Review across key versions");
    expect(reencryptReviewBodyForKey(rotated!, rotationKeyring, "rsa-v2")).toBeNull();
    expect(reencryptReviewBodyForKey("Legacy plaintext", rotationKeyring, "rsa-v2")).toMatch(/^rsa-v2:/);
  });
});

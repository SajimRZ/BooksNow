import { afterEach, describe, expect, it } from "vitest";
import {
  decryptRsaText,
  decryptVersionedUserValue,
  encryptRsaText,
  encryptExistingUserFields,
  generateRsaKeyPair,
  getRsaKeyPair,
  protectUserCollection,
  reencryptUserFieldsForKey,
  type UserEncryptionKeyring,
} from "@/lib/user-encryption";

const originalKeyVariables = {
  RSA_PUBLIC_MODULUS: process.env.RSA_PUBLIC_MODULUS,
  RSA_PUBLIC_EXPONENT: process.env.RSA_PUBLIC_EXPONENT,
  RSA_PRIVATE_EXPONENT: process.env.RSA_PRIVATE_EXPONENT,
  RSA_ACTIVE_KEY_VERSION: process.env.RSA_ACTIVE_KEY_VERSION,
  RSA_LEGACY_KEY_VERSION: process.env.RSA_LEGACY_KEY_VERSION,
};

afterEach(() => {
  for (const [key, value] of Object.entries(originalKeyVariables)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("custom RSA user-field encryption", () => {
  it("round-trips Unicode and multi-block data", () => {
    const key = generateRsaKeyPair(256);
    const value = "Reader 📚 ".repeat(12);
    expect(decryptRsaText(encryptRsaText(value, key), key)).toBe(value);
  });

  it("rejects missing RSA key configuration", () => {
    delete process.env.RSA_PUBLIC_MODULUS;
    delete process.env.RSA_PUBLIC_EXPONENT;
    delete process.env.RSA_PRIVATE_EXPONENT;
    expect(() => getRsaKeyPair()).toThrow("RSA_PUBLIC_MODULUS must be configured");
  });

  it("encrypts user fields on write and decrypts them on read", async () => {
    const key = generateRsaKeyPair(256);
    process.env.RSA_PUBLIC_MODULUS = String(key.modulus);
    process.env.RSA_PUBLIC_EXPONENT = String(key.publicExponent);
    process.env.RSA_PRIVATE_EXPONENT = String(key.privateExponent);

    const stored: Record<string, unknown>[] = [];
    const rawCollection = {
      async insertOne(document: Record<string, unknown>) {
        stored.push(document);
      },
      async findOne(query: Record<string, unknown>) {
        return stored.find((doc) => Object.entries(query).every(([field, value]) => {
          const actual = doc[field];
          if (value && typeof value === "object" && "$in" in value) {
            return (value.$in as unknown[]).includes(actual);
          }
          return actual === value;
        })) ?? null;
      },
      async updateOne(query: Record<string, unknown>, update: { $set?: Record<string, unknown> }) {
        const document = stored.find((doc) => Object.entries(query).every(([field, value]) => {
          const actual = doc[field];
          if (value && typeof value === "object" && "$in" in value) {
            return (value.$in as unknown[]).includes(actual);
          }
          return actual === value;
        }));
        if (document && update.$set) Object.assign(document, update.$set);
      },
      find(query: Record<string, unknown>) {
        return {
          sort(order: Record<string, unknown>) {
            void order;
            return this;
          },
          async toArray() {
            const emailQuery = query.email as { $in?: unknown[] };
            return stored.filter((doc) => emailQuery.$in?.includes(doc.email));
          },
        };
      },
    };
    const users = protectUserCollection(rawCollection);
    const user = { _id: "user-1", email: "READER@example.com", name: "Reader", image: null };

    await users.insertOne(user);
    expect(stored[0].email).not.toBe(user.email);
    expect(stored[0].name).not.toBe(user.name);
    expect(await users.findOne({ email: user.email.toLowerCase() })).toEqual({
      ...user,
      email: "reader@example.com",
    });
    await expect(users.find({ email: { $in: ["reader@example.com"] } }).sort({ name: 1 }).toArray()).resolves.toEqual([
      { ...user, email: "reader@example.com" },
    ]);

    await users.updateOne(
      { _id: user._id },
      { $set: { name: "Updated Reader", email: "updated@example.com", image: "https://example.com/avatar.png" } },
    );
    expect(stored[0].name).not.toBe("Updated Reader");
    expect(stored[0].email).not.toBe("updated@example.com");
    expect(stored[0].image).not.toBe("https://example.com/avatar.png");
    await expect(users.findOne({ _id: user._id })).resolves.toEqual({
      ...user,
      name: "Updated Reader",
      email: "updated@example.com",
      image: "https://example.com/avatar.png",
    });
  });

  it("encrypts legacy plaintext user fields during migration", async () => {
    const key = generateRsaKeyPair(256);
    process.env.RSA_PUBLIC_MODULUS = String(key.modulus);
    process.env.RSA_PUBLIC_EXPONENT = String(key.publicExponent);
    process.env.RSA_PRIVATE_EXPONENT = String(key.privateExponent);
    const stored: Record<string, unknown>[] = [
      { _id: "legacy-user", email: "legacy@example.com", name: "Legacy Reader", image: null },
    ];
    const users = protectUserCollection({
      async findOne(query: Record<string, unknown>) {
        return stored.find((document) => Object.entries(query).every(([field, value]) => {
          const actual = document[field];
          if (value && typeof value === "object" && "$in" in value) {
            return (value.$in as unknown[]).includes(actual);
          }
          return actual === value;
        })) ?? null;
      },
      find(_query: Record<string, unknown>) {
        void _query;
        return {
          async toArray() {
            return stored;
          },
        };
      },
      async updateOne(query: Record<string, unknown>, update: { $set?: Record<string, unknown> }) {
        const document = stored.find((candidate) => candidate._id === query._id);
        if (document && update.$set) Object.assign(document, update.$set);
      },
    });

    await encryptExistingUserFields(users);
    expect(stored[0].email).not.toBe("legacy@example.com");
    expect(await users.findOne({ email: "legacy@example.com" })).toMatchObject({
      email: "legacy@example.com",
      name: "Legacy Reader",
    });
  });

  it("adds a v1 marker to existing ciphertext without changing its decryptable payload", async () => {
    const key = generateRsaKeyPair(256);
    const keyring: UserEncryptionKeyring = {
      activeVersion: "rsa-v1",
      legacyVersion: "rsa-v1",
      keys: new Map([["rsa-v1", key]]),
    };
    const stored: Record<string, unknown>[] = [{
      _id: "old-cipher-user",
      email: encryptRsaText("old@example.com", key),
      name: encryptRsaText("Old Reader", key),
      image: null,
    }];
    const rawUsers = {
      find() {
        return { toArray: async () => stored };
      },
      async updateOne(query: Record<string, unknown>, update: { $set?: Record<string, unknown> }) {
        const document = stored.find((candidate) => candidate._id === query._id);
        if (document && update.$set) Object.assign(document, update.$set);
      },
    };

    await encryptExistingUserFields(rawUsers, keyring);
    expect(stored[0].email).toMatch(/^rsa-v1:/);
    expect(decryptVersionedUserValue(stored[0].email as string, keyring)).toBe("old@example.com");
    expect(decryptVersionedUserValue(stored[0].name as string, keyring)).toBe("Old Reader");
  });

  it("decrypts versioned data using its old key and resumes re-encryption idempotently", () => {
    const oldKey = generateRsaKeyPair(256);
    const nextKey = generateRsaKeyPair(256);
    const wrongSizeKey = generateRsaKeyPair(512);
    const oldCipher = `rsa-v1:${encryptRsaText("reader@example.com", oldKey)}`;
    const rotatingKeyring: UserEncryptionKeyring = {
      activeVersion: "rsa-v1",
      legacyVersion: "rsa-v1",
      keys: new Map([["rsa-v1", oldKey], ["rsa-v2", nextKey]]),
    };

    expect(decryptVersionedUserValue(oldCipher, rotatingKeyring)).toBe("reader@example.com");
    expect(() => decryptVersionedUserValue(oldCipher, {
      activeVersion: "rsa-v1",
      legacyVersion: "rsa-v1",
      keys: new Map([["rsa-v1", wrongSizeKey]]),
    })).toThrow();
    const firstPass = reencryptUserFieldsForKey(
      { _id: "reader", email: oldCipher, name: null },
      rotatingKeyring,
      "rsa-v2",
    );
    expect(firstPass.email).toMatch(/^rsa-v2:/);
    expect(reencryptUserFieldsForKey(
      { _id: "reader", ...firstPass },
      rotatingKeyring,
      "rsa-v2",
    )).toEqual({});
    expect(decryptVersionedUserValue(firstPass.email as string, {
      activeVersion: "rsa-v2",
      legacyVersion: "rsa-v1",
      keys: new Map([["rsa-v2", nextKey]]),
    })).toBe("reader@example.com");
  });

  it("finds users by email while versioned ciphertext formats coexist", async () => {
    const oldKey = generateRsaKeyPair(256);
    const newKey = generateRsaKeyPair(256);
    const keyring: UserEncryptionKeyring = {
      activeVersion: "rsa-v2",
      legacyVersion: "rsa-v1",
      keys: new Map([["rsa-v1", oldKey], ["rsa-v2", newKey]]),
    };
    const stored: Record<string, unknown>[] = [{
      _id: "old-reader",
      email: `rsa-v1:${encryptRsaText("reader@example.com", oldKey)}`,
      name: `rsa-v1:${encryptRsaText("Reader", oldKey)}`,
      image: null,
    }];
    const users = protectUserCollection({
      async findOne(query: Record<string, unknown>) {
        return stored.find((doc) => Object.entries(query).every(([field, value]) => {
          const actual = doc[field];
          if (value && typeof value === "object" && "$in" in value) {
            return (value.$in as unknown[]).includes(actual);
          }
          return actual === value;
        })) ?? null;
      },
      async updateOne(query: Record<string, unknown>, update: { $set?: Record<string, unknown> }) {
        const document = stored.find((doc) => Object.entries(query).every(([field, value]) => {
          const actual = doc[field];
          if (value && typeof value === "object" && "$in" in value) {
            return (value.$in as unknown[]).includes(actual);
          }
          return actual === value;
        }));
        if (document && update.$set) Object.assign(document, update.$set);
      },
    }, keyring);

    await expect(users.findOne({ email: "reader@example.com" })).resolves.toMatchObject({
      email: "reader@example.com",
      name: "Reader",
    });
    await users.updateOne({ _id: "old-reader" }, { $set: { name: "Updated Reader" } });
    expect(stored[0].name).toMatch(/^rsa-v2:/);
    await expect(users.findOne({ _id: "old-reader" })).resolves.toMatchObject({
      name: "Updated Reader",
    });
  });
});

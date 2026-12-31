import { afterEach, describe, expect, it } from "vitest";
import {
  decryptRsaText,
  encryptRsaText,
  encryptExistingUserFields,
  generateRsaKeyPair,
  getRsaKeyPair,
  protectUserCollection,
} from "@/lib/user-encryption";

const originalKeyVariables = {
  RSA_PUBLIC_MODULUS: process.env.RSA_PUBLIC_MODULUS,
  RSA_PUBLIC_EXPONENT: process.env.RSA_PUBLIC_EXPONENT,
  RSA_PRIVATE_EXPONENT: process.env.RSA_PRIVATE_EXPONENT,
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
        return stored.find((doc) => Object.entries(query).every(([field, value]) => doc[field] === value)) ?? null;
      },
      async updateOne(query: Record<string, unknown>, update: { $set?: Record<string, unknown> }) {
        const document = stored.find((doc) => Object.entries(query).every(([field, value]) => doc[field] === value));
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
        return stored.find((document) =>
          Object.entries(query).every(([field, value]) => document[field] === value),
        ) ?? null;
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
});

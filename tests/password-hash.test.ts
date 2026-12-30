import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  hashExistingPasswords,
  hashPassword,
  isHashedPassword,
  sha256Hex,
  verifyPassword,
} from "@/lib/password-hash";

describe("from-scratch SHA-256 salted password hashing", () => {
  it("matches standard SHA-256 test vectors including the lab5 reference input", () => {
    for (const sample of ["", "abc", "Cryptography", "correct horse battery staple", "Reader 📚 2026!"]) {
      const expected = createHash("sha256").update(sample, "utf8").digest("hex");
      expect(sha256Hex(sample)).toBe(expected);
    }
  });

  it("produces unique salted hashes for the same password", () => {
    const first = hashPassword("super-secret");
    const second = hashPassword("super-secret");

    expect(isHashedPassword(first)).toBe(true);
    expect(isHashedPassword(second)).toBe(true);
    expect(first).not.toBe(second);
    expect(first).not.toContain("super-secret");
  });

  it("verifies matching passwords and rejects wrong or tampered values", () => {
    const stored = hashPassword("correct-password");
    expect(verifyPassword("correct-password", stored)).toBe(true);
    expect(verifyPassword("wrong-password", stored)).toBe(false);
    expect(verifyPassword("", stored)).toBe(false);
    expect(verifyPassword("correct-password", "correct-password")).toBe(false);
    expect(verifyPassword("correct-password", stored.slice(0, -1) + (stored.endsWith("0") ? "1" : "0"))).toBe(false);
  });

  it("supports custom salt and iteration count deterministically", () => {
    const salt = "0123456789abcdef0123456789abcdef";
    const h1 = hashPassword("demo", { salt, iterations: 1 });
    const h2 = hashPassword("demo", { salt, iterations: 1 });
    expect(h1).toBe(`${salt}:1:${sha256Hex(`${salt}:demo`)}`);
    expect(h1).toBe(h2);
    expect(verifyPassword("demo", h1)).toBe(true);
  });

  it("migrates legacy plaintext passwords without re-hashing already hashed ones", async () => {
    const alreadyHashed = hashPassword("already-safe", { iterations: 10 });
    const stored: Record<string, unknown>[] = [
      { _id: "u1", passwordHash: "legacy-plain" },
      { _id: "u2", passwordHash: alreadyHashed },
      { _id: "u3", passwordHash: null },
    ];
    const users = {
      find(_query: object) {
        void _query;
        return {
          async toArray() {
            return stored;
          },
        };
      },
      async updateOne(query: { _id?: unknown }, update: { $set?: Record<string, unknown> }) {
        const doc = stored.find((row) => row._id === query._id);
        if (doc && update.$set) Object.assign(doc, update.$set);
      },
    };

    await hashExistingPasswords(users);

    expect(isHashedPassword(String(stored[0].passwordHash))).toBe(true);
    expect(verifyPassword("legacy-plain", String(stored[0].passwordHash))).toBe(true);
    expect(stored[1].passwordHash).toBe(alreadyHashed);
    expect(stored[2].passwordHash).toBeNull();
  });
});

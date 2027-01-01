import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { decryptSupportMessage, encryptSupportMessage } from "@/lib/support-crypto";
import type { SupportMessageContext } from "@/lib/support-crypto";

const originalKey = process.env.SUPPORT_ECC_PRIVATE_KEY_B64;
const context: SupportMessageContext = {
  libraryId: "library-1",
  issueId: "issue-1",
  messageId: "message-1",
  senderId: "user-1",
  issueOwnerId: "user-1",
  senderRole: "member",
  createdAt: new Date("2026-12-31T12:00:00.000Z"),
};

afterEach(() => {
  if (originalKey === undefined) delete process.env.SUPPORT_ECC_PRIVATE_KEY_B64;
  else process.env.SUPPORT_ECC_PRIVATE_KEY_B64 = originalKey;
});

function configureScalarKey(scalar = 7n) {
  const keyBytes = Buffer.from(scalar.toString(16).padStart(64, "0"), "hex");
  process.env.SUPPORT_ECC_PRIVATE_KEY_B64 = keyBytes.toString("base64");
}

function configureLegacyDerKey(scalar = 7n) {
  const scalarBytes = Buffer.from(scalar.toString(16).padStart(64, "0"), "hex");
  const der = Buffer.from([
    0x30, 0x41,
    0x02, 0x01, 0x00,
    0x30, 0x13,
    0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01,
    0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07,
    0x04, 0x27,
    0x30, 0x25,
    0x02, 0x01, 0x01,
    0x04, 0x20,
    ...scalarBytes,
  ]);
  process.env.SUPPORT_ECC_PRIVATE_KEY_B64 = der.toString("base64");
}

describe("support message encryption", () => {
  it("encrypts and authenticates UTF-8 messages with custom ECC ElGamal", () => {
    configureScalarKey();
    const plaintext = "Please help me find a book 📚 ".repeat(20);
    const envelope = encryptSupportMessage(plaintext, context);

    expect(envelope.version).toBe(2);
    expect(JSON.stringify(envelope)).not.toContain(plaintext);
    expect(decryptSupportMessage(envelope, context)).toBe(plaintext);
  });

  it("round-trips the maximum validated message size within the stored envelope limit", () => {
    configureScalarKey();
    const plaintext = "图".repeat(2000);
    const envelope = encryptSupportMessage(plaintext, context);

    expect(envelope.plaintextLength).toBe(6000);
    expect(envelope.ciphertext.length).toBeLessThanOrEqual(32_000);
    expect(decryptSupportMessage(envelope, context)).toBe(plaintext);
  });

  it("rejects changed ciphertext and messages moved to a different context", () => {
    configureScalarKey();
    const envelope = encryptSupportMessage("Private question", context);
    const ciphertext = Buffer.from(envelope.ciphertext, "base64url");
    ciphertext[ciphertext.length - 1] ^= 1;

    expect(() => decryptSupportMessage({ ...envelope, ciphertext: ciphertext.toString("base64url") }, context)).toThrow(
      "Support message MAC verification failed.",
    );
    expect(() =>
      decryptSupportMessage(envelope, { ...context, issueOwnerId: "another-user" }),
    ).toThrow("Support message MAC verification failed.");
  });

  it("accepts existing PKCS#8 key configuration without crypto-library parsing", () => {
    configureLegacyDerKey();
    const plaintext = "Existing key configuration";
    expect(decryptSupportMessage(encryptSupportMessage(plaintext, context), context)).toBe(plaintext);
  });

  it("rejects old AES-GCM envelopes explicitly instead of attempting symmetric decryption", () => {
    configureScalarKey();
    expect(() => decryptSupportMessage({ version: 1 }, context)).toThrow(
      "This legacy AES-GCM message is unavailable in the ECC-only project build.",
    );
  });

  it("fails explicitly when the server key is missing", () => {
    delete process.env.SUPPORT_ECC_PRIVATE_KEY_B64;
    expect(() => encryptSupportMessage("test", context)).toThrow(
      "SUPPORT_ECC_PRIVATE_KEY_B64 is required",
    );
  });
});

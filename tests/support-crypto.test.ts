import { generateKeyPairSync } from "node:crypto";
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

function configureKey() {
  const { privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { format: "der", type: "pkcs8" },
    publicKeyEncoding: { format: "der", type: "spki" },
  });
  process.env.SUPPORT_ECC_PRIVATE_KEY_B64 = Buffer.from(privateKey).toString("base64");
}

describe("support message encryption", () => {
  it("encrypts and authenticates a message with an ephemeral P-256 key", () => {
    configureKey();
    const plaintext = "Please help me find a book 📚";
    const envelope = encryptSupportMessage(plaintext, context);

    expect(JSON.stringify(envelope)).not.toContain(plaintext);
    expect(decryptSupportMessage(envelope, context)).toBe(plaintext);
  });

  it("rejects a changed ciphertext and a message moved to a different context", () => {
    configureKey();
    const envelope = encryptSupportMessage("Private question", context);

    expect(() => decryptSupportMessage({ ...envelope, ciphertext: "YXR0YWNr" }, context)).toThrow(
      "Support message MAC verification failed.",
    );
    expect(() =>
      decryptSupportMessage(envelope, { ...context, issueOwnerId: "another-user" }),
    ).toThrow("Support message MAC verification failed.");
  });

  it("fails explicitly when the server key is missing", () => {
    delete process.env.SUPPORT_ECC_PRIVATE_KEY_B64;
    expect(() => encryptSupportMessage("test", context)).toThrow(
      "SUPPORT_ECC_PRIVATE_KEY_B64 is required",
    );
  });
});

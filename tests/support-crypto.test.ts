import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { decryptSupportMessage, encryptSupportMessage } from "@/lib/support-crypto";
import type { SupportMessageContext } from "@/lib/support-crypto";
import {
  P256_CURVE,
  modPow,
  pointAdd,
  scalarMultiply,
} from "@/lib/ecc";
import { hmacSha256Hex } from "@/lib/mac";
import type { SupportEccKeyring } from "@/lib/support-key-management";

const context: SupportMessageContext = {
  libraryId: "library-1",
  issueId: "issue-1",
  messageId: "message-1",
  senderId: "user-1",
  issueOwnerId: "user-1",
  senderRole: "member",
  createdAt: new Date("2026-12-31T12:00:00.000Z"),
};

function makeKeyring(
  activeKeyVersion = "support-ecc-v1",
  entries: Array<[string, bigint]> = [["support-ecc-v1", 7n]],
): SupportEccKeyring {
  return {
    activeKeyVersion,
    legacyKeyVersion: "support-ecc-v1",
    keys: new Map(entries.map(([keyVersion, privateScalar]) => [
      keyVersion,
      {
        keyVersion,
        privateScalar,
        publicKey: scalarMultiply(P256_CURVE, privateScalar),
      },
    ])),
  };
}

function mod(value: bigint, modulus: bigint): bigint {
  const remainder = value % modulus;
  return remainder < 0n ? remainder + modulus : remainder;
}

function fixedBytes(value: bigint, length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let remaining = value;
  for (let index = length - 1; index >= 0; index--) {
    bytes[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return bytes;
}

function encodePoint(point: { x: bigint; y: bigint } | null): Uint8Array {
  if (!point) return new Uint8Array(33);
  const encoded = new Uint8Array(33);
  encoded[0] = Number(point.y & 1n) === 0 ? 2 : 3;
  encoded.set(fixedBytes(point.x, 32), 1);
  return encoded;
}

function encodeMessagePoint(block: Uint8Array) {
  let message = 0n;
  for (const byte of block) message = (message << 8n) | BigInt(byte);
  for (let suffix = 0n; suffix < 256n; suffix++) {
    const x = (message << 8n) + suffix;
    const rhs = mod(x * x * x + P256_CURVE.a * x + P256_CURVE.b, P256_CURVE.p);
    const y = modPow(rhs, (P256_CURVE.p + 1n) / 4n, P256_CURVE.p);
    if (mod(y * y, P256_CURVE.p) === rhs) {
      return { x, y: (y & 1n) === 0n ? y : P256_CURVE.p - y };
    }
  }
  throw new Error("Unable to create legacy test point.");
}

function legacyContextString(value: SupportMessageContext): string {
  return JSON.stringify([
    value.libraryId,
    value.issueId,
    value.messageId,
    value.senderId,
    value.issueOwnerId,
    value.senderRole,
    value.createdAt.toISOString(),
  ]);
}

function makeLegacyV2Envelope(plaintext: string) {
  const plaintextBytes = new TextEncoder().encode(plaintext);
  if (plaintextBytes.length > 24) throw new Error("Test fixture must fit in one legacy block.");
  const privateScalar = 7n;
  const ephemeralScalar = 5n;
  const sharedPoint = scalarMultiply(P256_CURVE, privateScalar * ephemeralScalar);
  const ephemeralPoint = scalarMultiply(P256_CURVE, ephemeralScalar);
  if (!sharedPoint || !ephemeralPoint) throw new Error("Unable to create legacy test points.");
  const messagePoint = encodeMessagePoint(plaintextBytes);
  const encryptedPoint = pointAdd(P256_CURVE, messagePoint, sharedPoint);
  const ciphertext = Buffer.from(
    new Uint8Array([...encodePoint(ephemeralPoint), ...encodePoint(encryptedPoint)]),
  ).toString("base64url");
  const envelopeWithoutMac = { version: 2 as const, plaintextLength: plaintextBytes.length, ciphertext };
  const macInput = JSON.stringify([
    envelopeWithoutMac.version,
    envelopeWithoutMac.plaintextLength,
    envelopeWithoutMac.ciphertext,
    legacyContextString(context),
  ]);
  return {
    ...envelopeWithoutMac,
    mac: hmacSha256Hex(encodePoint(sharedPoint), new TextEncoder().encode(macInput)),
  };
}

describe("support message encryption", () => {
  it("encrypts and authenticates UTF-8 messages with custom ECC ElGamal", () => {
    const keyring = makeKeyring();
    const plaintext = "Please help me find a book 📚 ".repeat(20);
    const envelope = encryptSupportMessage(plaintext, context, keyring);

    expect(envelope.version).toBe(3);
    expect(envelope.keyVersion).toBe("support-ecc-v1");
    expect(JSON.stringify(envelope)).not.toContain(plaintext);
    expect(decryptSupportMessage(envelope, context, keyring)).toBe(plaintext);
  });

  it("round-trips the maximum validated message size within the stored envelope limit", () => {
    const keyring = makeKeyring();
    const plaintext = "图".repeat(2000);
    const envelope = encryptSupportMessage(plaintext, context, keyring);

    expect(envelope.plaintextLength).toBe(6000);
    expect(envelope.ciphertext.length).toBeLessThanOrEqual(32_000);
    expect(decryptSupportMessage(envelope, context, keyring)).toBe(plaintext);
  });

  it("rejects changed ciphertext and messages moved to a different context", () => {
    const keyring = makeKeyring();
    const envelope = encryptSupportMessage("Private question", context, keyring);
    const ciphertext = Buffer.from(envelope.ciphertext, "base64url");
    ciphertext[ciphertext.length - 1] ^= 1;

    expect(() =>
      decryptSupportMessage({ ...envelope, ciphertext: ciphertext.toString("base64url") }, context, keyring),
    ).toThrow("Support message MAC verification failed.");
    expect(() =>
      decryptSupportMessage(envelope, { ...context, issueOwnerId: "another-user" }, keyring),
    ).toThrow("Support message MAC verification failed.");
  });

  it("decrypts older unversioned ECC v2 messages with the retained legacy key", () => {
    const keyring = makeKeyring("support-ecc-v2", [
      ["support-ecc-v1", 7n],
      ["support-ecc-v2", 11n],
    ]);
    const legacyEnvelope = makeLegacyV2Envelope("Old ECC message");

    expect(decryptSupportMessage(legacyEnvelope, context, keyring)).toBe("Old ECC message");
  });

  it("encrypts with the active key and decrypts older key versions after rotation", () => {
    const originalKeyring = makeKeyring();
    const oldEnvelope = encryptSupportMessage("Before rotation", context, originalKeyring);
    const rotatedKeyring = makeKeyring("support-ecc-v2", [
      ["support-ecc-v1", 7n],
      ["support-ecc-v2", 11n],
    ]);

    const newEnvelope = encryptSupportMessage("After rotation", context, rotatedKeyring);
    expect(newEnvelope.keyVersion).toBe("support-ecc-v2");
    expect(decryptSupportMessage(oldEnvelope, context, rotatedKeyring)).toBe("Before rotation");
    expect(decryptSupportMessage(newEnvelope, context, rotatedKeyring)).toBe("After rotation");
  });

  it("rejects old AES-GCM envelopes explicitly instead of attempting symmetric decryption", () => {
    expect(() => decryptSupportMessage({ version: 1 }, context, makeKeyring())).toThrow(
      "This legacy AES-GCM message is unavailable in the ECC-only project build.",
    );
  });

  it("rejects tampering with the selected key version", () => {
    const keyring = makeKeyring("support-ecc-v1", [
      ["support-ecc-v1", 7n],
      ["support-ecc-v2", 11n],
    ]);
    const envelope = encryptSupportMessage("Private question", context, keyring);

    expect(() =>
      decryptSupportMessage({ ...envelope, keyVersion: "support-ecc-v2" }, context, keyring),
    ).toThrow("Support message MAC verification failed.");
  });
});

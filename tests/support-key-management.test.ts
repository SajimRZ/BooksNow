import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  buildEncryptedSupportEccKeyEnvelope,
  createSupportEccKeyPair,
  resolveSupportEccKeyRecord,
  supportPrivateScalarFromBytes,
  type SupportEccKeyRecord,
} from "@/lib/support-key-management";
import { generateRsaKeyPair } from "@/lib/user-encryption";

const ENV_NAMES = [
  "RSA_KEK_PUBLIC_MODULUS",
  "RSA_KEK_PUBLIC_EXPONENT",
  "RSA_KEK_PRIVATE_EXPONENT",
  "SUPPORT_ECC_V2_PRIVATE_KEY_B64",
] as const;
const originalEnv = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));

afterEach(() => {
  for (const name of ENV_NAMES) {
    if (originalEnv[name] === undefined) delete process.env[name];
    else process.env[name] = originalEnv[name];
  }
});

function configureKek() {
  const kek = generateRsaKeyPair(512);
  process.env.RSA_KEK_PUBLIC_MODULUS = String(kek.modulus);
  process.env.RSA_KEK_PUBLIC_EXPONENT = String(kek.publicExponent);
  process.env.RSA_KEK_PRIVATE_EXPONENT = String(kek.privateExponent);
}

describe("support ECC key management", () => {
  it("wraps the private-key reference and resolves the server-held scalar", () => {
    configureKek();
    const pair = createSupportEccKeyPair(7n);
    process.env.SUPPORT_ECC_V2_PRIVATE_KEY_B64 = Buffer.from(
      pair.privateScalar.toString(16).padStart(64, "0"),
      "hex",
    ).toString("base64");
    const envelope = {
      keyVersion: "support-ecc-v2",
      curve: "P-256" as const,
      publicKeyX: String(pair.publicKey?.x),
      publicKeyY: String(pair.publicKey?.y),
      privateSecretReference: "SUPPORT_ECC_V2_PRIVATE_KEY_B64",
    };
    const record: SupportEccKeyRecord = {
      id: envelope.keyVersion,
      keyVersion: envelope.keyVersion,
      status: "prepared",
      curve: envelope.curve,
      publicKeyX: envelope.publicKeyX,
      publicKeyY: envelope.publicKeyY,
      encryptedKeyPayload: buildEncryptedSupportEccKeyEnvelope(envelope),
      createdAt: "2027-01-01T00:00:00.000Z",
      activatedAt: null,
      retiredAt: null,
      revokedAt: null,
    };

    expect(record.encryptedKeyPayload).not.toContain(envelope.privateSecretReference);
    expect(resolveSupportEccKeyRecord(record)).toMatchObject({
      keyVersion: "support-ecc-v2",
      privateScalar: 7n,
      publicKey: pair.publicKey,
    });
  });

  it("rejects a database public key that does not match the protected key envelope", () => {
    configureKek();
    const pair = createSupportEccKeyPair(7n);
    const envelope = {
      keyVersion: "support-ecc-v1",
      curve: "P-256" as const,
      publicKeyX: String(pair.publicKey?.x),
      publicKeyY: String(pair.publicKey?.y),
      privateSecretReference: "SUPPORT_ECC_PRIVATE_KEY_B64",
    };
    const record: SupportEccKeyRecord = {
      id: envelope.keyVersion,
      keyVersion: envelope.keyVersion,
      status: "active",
      curve: envelope.curve,
      publicKeyX: String(BigInt(envelope.publicKeyX) + 1n),
      publicKeyY: envelope.publicKeyY,
      encryptedKeyPayload: buildEncryptedSupportEccKeyEnvelope(envelope),
      createdAt: "2027-01-01T00:00:00.000Z",
      activatedAt: "2027-01-01T00:00:00.000Z",
      retiredAt: null,
      revokedAt: null,
    };

    expect(() => resolveSupportEccKeyRecord(record)).toThrow(
      "The support ECC key record and KEK-protected envelope do not match.",
    );
  });

  it("continues to parse the existing P-256 PKCS#8 private-key format", () => {
    const scalarBytes = Buffer.from("00".repeat(31) + "07", "hex");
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

    expect(supportPrivateScalarFromBytes(der)).toBe(7n);
  });
});

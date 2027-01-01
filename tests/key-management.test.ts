import { afterEach, describe, expect, it } from "vitest";
import {
  buildEncryptedKeyEnvelope,
  decryptKeyEnvelope,
  getRsaKekPair,
  resolveRsaKeyPairFromRecord,
  type RsaKeyRecord,
} from "@/lib/key-management";
import { generateRsaKeyPair } from "@/lib/user-encryption";

const KEK_ENV = [
  "RSA_KEK_PUBLIC_MODULUS",
  "RSA_KEK_PUBLIC_EXPONENT",
  "RSA_KEK_PRIVATE_EXPONENT",
] as const;
const original = Object.fromEntries(KEK_ENV.map((name) => [name, process.env[name]]));

afterEach(() => {
  for (const name of KEK_ENV) {
    if (original[name] === undefined) delete process.env[name];
    else process.env[name] = original[name];
  }
});

describe("RSA key management envelopes", () => {
  it("encrypts private-key references and resolves a server-only private key", () => {
    const pair = generateRsaKeyPair(256);
    process.env.RSA_KEK_PUBLIC_MODULUS = String(pair.modulus);
    process.env.RSA_KEK_PUBLIC_EXPONENT = String(pair.publicExponent);
    process.env.RSA_KEK_PRIVATE_EXPONENT = String(pair.privateExponent);
    process.env.RSA_V2_PRIVATE_EXPONENT = "123456789";

    const envelope = {
      publicModulus: "987654321",
      publicExponent: "65537",
      privateSecretReference: "RSA_V2_PRIVATE_EXPONENT",
    };
    const encrypted = buildEncryptedKeyEnvelope(envelope);
    expect(decryptKeyEnvelope(encrypted)).toEqual(envelope);

    const record: RsaKeyRecord = {
      id: "rsa-v2",
      keyVersion: "rsa-v2",
      status: "active",
      publicModulus: envelope.publicModulus,
      publicExponent: envelope.publicExponent,
      encryptedKeyPayload: encrypted,
      createdAt: "2027-01-01T00:00:00.000Z",
      activatedAt: "2027-01-01T00:00:00.000Z",
      retiredAt: null,
      revokedAt: null,
    };
    const resolved = resolveRsaKeyPairFromRecord(record);
    expect(resolved.modulus).toBe(987654321n);
    expect(resolved.publicExponent).toBe(65537n);
    expect(resolved.privateExponent).toBe(123456789n);
    expect(getRsaKekPair().modulus).toBe(pair.modulus);
  });
});

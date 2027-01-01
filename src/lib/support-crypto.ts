import "server-only";
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { z } from "zod";
import type { EncryptedSupportMessage, Role } from "@/lib/db/schema";

export type SupportMessageContext = {
  libraryId: string;
  issueId: string;
  messageId: string;
  senderId: string;
  issueOwnerId: string;
  senderRole: Role;
  createdAt: Date;
};

const EnvelopeSchema = z.object({
  version: z.literal(1),
  ephemeralPublicKey: z.string().min(1).max(512),
  salt: z.string().min(1).max(64),
  iv: z.string().min(1).max(64),
  ciphertext: z.string().max(20_000),
  authTag: z.string().min(1).max(64),
  mac: z.string().min(1).max(64),
}).strict();

function getPrivateKey() {
  const encoded = process.env.SUPPORT_ECC_PRIVATE_KEY_B64;
  if (!encoded) {
    throw new Error("SUPPORT_ECC_PRIVATE_KEY_B64 is required. Run npm run db:generate-support-key and configure the output.");
  }
  const key = createPrivateKey({
    key: Buffer.from(encoded, "base64"),
    format: "der",
    type: "pkcs8",
  });
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("SUPPORT_ECC_PRIVATE_KEY_B64 must contain a P-256 private key.");
  }
  return key;
}

function contextString(context: SupportMessageContext): string {
  return JSON.stringify([
    context.libraryId,
    context.issueId,
    context.messageId,
    context.senderId,
    context.issueOwnerId,
    context.senderRole,
    context.createdAt.toISOString(),
  ]);
}

function deriveKey(secret: Uint8Array, salt: Uint8Array, label: string, context: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, salt, Buffer.from(`BooksNow/support/${label}/v1/${context}`), 32));
}

function macInput(envelope: Omit<EncryptedSupportMessage, "mac">, context: string): string {
  return JSON.stringify([
    envelope.version,
    envelope.ephemeralPublicKey,
    envelope.salt,
    envelope.iv,
    envelope.ciphertext,
    envelope.authTag,
    context,
  ]);
}

export function encryptSupportMessage(
  plaintext: string,
  context: SupportMessageContext,
): EncryptedSupportMessage {
  const privateKey = getPrivateKey();
  const { privateKey: ephemeralPrivateKey, publicKey: ephemeralPublicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const sharedSecret = diffieHellman({
    privateKey: ephemeralPrivateKey,
    publicKey: createPublicKey(privateKey),
  });
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const aad = contextString(context);
  const encryptionKey = deriveKey(sharedSecret, salt, "encryption", aad);
  const macKey = deriveKey(privateKey.export({ format: "der", type: "pkcs8" }), salt, "mac", aad);

  const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const envelopeWithoutMac = {
    version: 1 as const,
    ephemeralPublicKey: ephemeralPublicKey.export({ format: "der", type: "spki" }).toString("base64url"),
    salt: salt.toString("base64url"),
    iv: iv.toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
    authTag: cipher.getAuthTag().toString("base64url"),
  };
  const mac = createHmac("sha256", macKey)
    .update(macInput(envelopeWithoutMac, aad))
    .digest("base64url");

  return { ...envelopeWithoutMac, mac };
}

export function decryptSupportMessage(
  candidate: unknown,
  context: SupportMessageContext,
): string {
  const envelope = EnvelopeSchema.parse(candidate);
  const privateKey = getPrivateKey();
  const ephemeralPublicKey = createPublicKey({
    key: Buffer.from(envelope.ephemeralPublicKey, "base64url"),
    format: "der",
    type: "spki",
  });
  const salt = Buffer.from(envelope.salt, "base64url");
  const iv = Buffer.from(envelope.iv, "base64url");
  const authTag = Buffer.from(envelope.authTag, "base64url");
  const ciphertext = Buffer.from(envelope.ciphertext, "base64url");
  const aad = contextString(context);
  if (salt.length !== 16 || iv.length !== 12 || authTag.length !== 16) {
    throw new Error("Malformed support message encryption envelope.");
  }

  const macKey = deriveKey(privateKey.export({ format: "der", type: "pkcs8" }), salt, "mac", aad);
  const { mac, ...envelopeWithoutMac } = envelope;
  const expectedMac = createHmac("sha256", macKey)
    .update(macInput(envelopeWithoutMac, aad))
    .digest();
  const suppliedMac = Buffer.from(mac, "base64url");
  if (suppliedMac.length !== expectedMac.length || !timingSafeEqual(suppliedMac, expectedMac)) {
    throw new Error("Support message MAC verification failed.");
  }

  const sharedSecret = diffieHellman({ privateKey, publicKey: ephemeralPublicKey });
  const encryptionKey = deriveKey(sharedSecret, salt, "encryption", aad);
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey, iv);
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

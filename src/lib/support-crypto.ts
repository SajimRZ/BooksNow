import "server-only";
import { z } from "zod";
import { constantTimeEqualStrings, hmacSha256Hex } from "@/lib/mac";
import {
  P256_CURVE,
  P256_ORDER,
  isOnCurve,
  modPow,
  pointAdd,
  randomScalar,
  scalarMultiply,
  type EllipticCurve,
  type EllipticPoint,
} from "@/lib/ecc";
import type { EncryptedSupportMessageV2, EncryptedSupportMessageV3, Role } from "@/lib/db/schema";
import type { SupportEccKeyring } from "@/lib/support-key-management";

export type SupportMessageContext = {
  libraryId: string;
  issueId: string;
  messageId: string;
  senderId: string;
  issueOwnerId: string;
  senderRole: Role;
  createdAt: Date;
};

const P = P256_CURVE.p;
const CURVE: EllipticCurve = P256_CURVE;
const ORDER = P256_ORDER;
const POINT_BYTES = 33;
const CIPHERTEXT_BLOCK_BYTES = POINT_BYTES * 2;
const PLAINTEXT_BLOCK_BYTES = 24;
const MAX_PLAINTEXT_BYTES = 8000;
const textEncoder = new TextEncoder();

const EccElGamalV2EnvelopeSchema = z.object({
  version: z.literal(2),
  plaintextLength: z.number().int().min(1).max(MAX_PLAINTEXT_BYTES),
  ciphertext: z.string().min(1).max(32_000).regex(/^[A-Za-z0-9_-]+$/),
  mac: z.string().regex(/^[0-9a-f]{64}$/i),
}).strict();
const EccElGamalV3EnvelopeSchema = z.object({
  version: z.literal(3),
  keyVersion: z.string().regex(/^support-ecc-v\d+$/),
  plaintextLength: z.number().int().min(1).max(MAX_PLAINTEXT_BYTES),
  ciphertext: z.string().min(1).max(32_000).regex(/^[A-Za-z0-9_-]+$/),
  mac: z.string().regex(/^[0-9a-f]{64}$/i),
}).strict();

function mod(value: bigint, modulus: bigint): bigint {
  const remainder = value % modulus;
  return remainder < 0n ? remainder + modulus : remainder;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

function bigIntToBytes(value: bigint, length: number): Uint8Array {
  if (value < 0n) throw new RangeError("Cannot encode a negative integer.");
  const bytes = new Uint8Array(length);
  let remaining = value;
  for (let index = length - 1; index >= 0; index--) {
    bytes[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  if (remaining !== 0n) throw new RangeError("The integer does not fit in the requested byte length.");
  return bytes;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

function encodePoint(point: EllipticPoint): Uint8Array {
  if (!point) return new Uint8Array(POINT_BYTES);
  if (!isOnCurve(CURVE, point)) throw new Error("Cannot encode an invalid ECC point.");
  const encoded = new Uint8Array(POINT_BYTES);
  encoded[0] = Number(point.y & 1n) === 0 ? 2 : 3;
  encoded.set(bigIntToBytes(point.x, 32), 1);
  return encoded;
}

function decodePoint(encoded: Uint8Array, allowInfinity: boolean): EllipticPoint {
  if (encoded.length !== POINT_BYTES) throw new Error("Malformed ECC point length.");
  if (encoded.every((byte) => byte === 0)) {
    if (allowInfinity) return null;
    throw new Error("The ECC point at infinity is not valid here.");
  }
  if (encoded[0] !== 2 && encoded[0] !== 3) throw new Error("Malformed compressed ECC point.");

  const x = bytesToBigInt(encoded.subarray(1));
  if (x >= P) throw new Error("ECC point coordinate is out of range.");
  const rhs = mod(x * x * x + CURVE.a * x + CURVE.b, P);
  // P-256's prime is 3 mod 4, so this exponent computes a square root candidate.
  let y = modPow(rhs, (P + 1n) / 4n, P);
  if (mod(y * y, P) !== rhs) throw new Error("ECC point is not on the curve.");
  if (Number(y & 1n) !== (encoded[0] & 1)) y = mod(-y, P);
  const point = { x, y };
  if (!isOnCurve(CURVE, point)) throw new Error("ECC point is not on the curve.");
  return point;
}

function encodePlaintextBlock(block: Uint8Array): EllipticPoint {
  const message = bytesToBigInt(block);
  // Keep one byte of x for try-and-increment; decoding recovers the block with x >> 8.
  const xBase = message << 8n;
  for (let suffix = 0n; suffix < 256n; suffix++) {
    const x = xBase + suffix;
    if (x >= P) break;
    const rhs = mod(x * x * x + CURVE.a * x + CURVE.b, P);
    const y = modPow(rhs, (P + 1n) / 4n, P);
    if (mod(y * y, P) === rhs) {
      return { x, y: (y & 1n) === 0n ? y : P - y };
    }
  }
  throw new Error("Could not encode the support message block as an ECC point.");
}

function decodePlaintextBlock(point: EllipticPoint, length: number): Uint8Array {
  if (!point) throw new Error("Decrypted support message block is invalid.");
  return bigIntToBytes(point.x >> 8n, length);
}

function subtractPoints(left: EllipticPoint, right: EllipticPoint): EllipticPoint {
  if (!right) return left;
  return pointAdd(CURVE, left, { x: right.x, y: mod(-right.y, P) });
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

type SupportEnvelopeWithoutMac =
  | Omit<EncryptedSupportMessageV2, "mac">
  | Omit<EncryptedSupportMessageV3, "mac">;

function eccMacInput(envelope: SupportEnvelopeWithoutMac, context: string): string {
  if (envelope.version === 2) {
    return JSON.stringify([envelope.version, envelope.plaintextLength, envelope.ciphertext, context]);
  }
  return JSON.stringify([
    envelope.version,
    envelope.keyVersion,
    envelope.plaintextLength,
    envelope.ciphertext,
    context,
  ]);
}

export function encryptSupportMessage(
  plaintext: string,
  context: SupportMessageContext,
  keyring: SupportEccKeyring,
): EncryptedSupportMessageV3 {
  const activeKey = keyring.keys.get(keyring.activeKeyVersion);
  if (!activeKey || !activeKey.publicKey) {
    throw new Error(`The active support ECC key ${keyring.activeKeyVersion} is unavailable.`);
  }

  const plaintextBytes = textEncoder.encode(plaintext);
  if (plaintextBytes.length === 0 || plaintextBytes.length > MAX_PLAINTEXT_BYTES) {
    throw new Error("Support message is outside the supported plaintext size.");
  }
  const aad = contextString(context);
  const encryptedPoints: Uint8Array[] = [];
  const sharedPoints: Uint8Array[] = [];

  for (let offset = 0; offset < plaintextBytes.length; offset += PLAINTEXT_BLOCK_BYTES) {
    const block = plaintextBytes.subarray(offset, Math.min(offset + PLAINTEXT_BLOCK_BYTES, plaintextBytes.length));
    const messagePoint = encodePlaintextBlock(block);
    const ephemeralScalar = randomScalar(ORDER);
    const ephemeralPoint = scalarMultiply(CURVE, ephemeralScalar);
    const sharedPoint = scalarMultiply(CURVE, ephemeralScalar, activeKey.publicKey);
    if (!ephemeralPoint || !sharedPoint) throw new Error("ECC encryption generated an invalid point.");

    encryptedPoints.push(encodePoint(ephemeralPoint), encodePoint(pointAdd(CURVE, messagePoint, sharedPoint)));
    sharedPoints.push(encodePoint(sharedPoint));
  }

  const envelopeWithoutMac = {
    version: 3 as const,
    keyVersion: activeKey.keyVersion,
    plaintextLength: plaintextBytes.length,
    ciphertext: Buffer.from(concatBytes(encryptedPoints)).toString("base64url"),
  };
  const mac = hmacSha256Hex(concatBytes(sharedPoints), textEncoder.encode(eccMacInput(envelopeWithoutMac, aad)));
  return { ...envelopeWithoutMac, mac };
}

function decryptVersion2(
  candidate: unknown,
  context: SupportMessageContext,
  privateScalar: bigint,
): string {
  const envelope = EccElGamalV2EnvelopeSchema.parse(candidate);
  return decryptEnvelope(envelope, context, privateScalar);
}

function decryptVersion3(
  candidate: unknown,
  context: SupportMessageContext,
  privateScalar: bigint,
): string {
  const envelope = EccElGamalV3EnvelopeSchema.parse(candidate);
  return decryptEnvelope(envelope, context, privateScalar);
}

function decryptEnvelope(
  envelope: EncryptedSupportMessageV2 | EncryptedSupportMessageV3,
  context: SupportMessageContext,
  privateScalar: bigint,
): string {
  const ciphertext = Buffer.from(envelope.ciphertext, "base64url");
  if (ciphertext.toString("base64url") !== envelope.ciphertext) {
    throw new Error("Malformed support message ciphertext encoding.");
  }
  const blockCount = Math.ceil(envelope.plaintextLength / PLAINTEXT_BLOCK_BYTES);
  if (ciphertext.length !== blockCount * CIPHERTEXT_BLOCK_BYTES) {
    throw new Error("Malformed support message ciphertext length.");
  }

  const sharedPoints: Uint8Array[] = [];
  for (let index = 0; index < blockCount; index++) {
    const offset = index * CIPHERTEXT_BLOCK_BYTES;
    const ephemeralPoint = decodePoint(ciphertext.subarray(offset, offset + POINT_BYTES), false);
    const sharedPoint = scalarMultiply(CURVE, privateScalar, ephemeralPoint);
    if (!sharedPoint) throw new Error("ECC decryption generated an invalid shared point.");
    sharedPoints.push(encodePoint(sharedPoint));
  }

  const { mac, ...envelopeWithoutMac } = envelope;
  const expectedMac = hmacSha256Hex(
    concatBytes(sharedPoints),
    textEncoder.encode(eccMacInput(envelopeWithoutMac, contextString(context))),
  );
  if (!constantTimeEqualStrings(expectedMac, mac.toLowerCase())) {
    throw new Error("Support message MAC verification failed.");
  }

  const plaintextChunks: Uint8Array[] = [];
  for (let index = 0; index < blockCount; index++) {
    const offset = index * CIPHERTEXT_BLOCK_BYTES + POINT_BYTES;
    const encryptedPoint = decodePoint(ciphertext.subarray(offset, offset + POINT_BYTES), true);
    const sharedPoint = decodePoint(sharedPoints[index], false);
    const messagePoint = subtractPoints(encryptedPoint, sharedPoint);
    const blockLength = Math.min(
      PLAINTEXT_BLOCK_BYTES,
      envelope.plaintextLength - index * PLAINTEXT_BLOCK_BYTES,
    );
    plaintextChunks.push(decodePlaintextBlock(messagePoint, blockLength));
  }

  const plaintext = concatBytes(plaintextChunks);
  if (plaintext.length !== envelope.plaintextLength) throw new Error("Invalid support message plaintext length.");
  return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
}

export function decryptSupportMessage(
  candidate: unknown,
  context: SupportMessageContext,
  keyring: SupportEccKeyring,
): string {
  if (typeof candidate !== "object" || candidate === null || !("version" in candidate)) {
    throw new Error("Unsupported support message envelope.");
  }
  if (candidate.version === 1) {
    throw new Error("This legacy AES-GCM message is unavailable in the ECC-only project build.");
  }
  if (candidate.version === 2) {
    const key = keyring.keys.get(keyring.legacyKeyVersion);
    if (!key) throw new Error(`Legacy support ECC key ${keyring.legacyKeyVersion} is unavailable.`);
    return decryptVersion2(candidate, context, key.privateScalar);
  }
  if (candidate.version === 3 && "keyVersion" in candidate && typeof candidate.keyVersion === "string") {
    const key = keyring.keys.get(candidate.keyVersion);
    if (!key) throw new Error(`Support ECC key ${candidate.keyVersion} is unavailable.`);
    return decryptVersion3(candidate, context, key.privateScalar);
  }
  throw new Error("Unsupported support message envelope version.");
}

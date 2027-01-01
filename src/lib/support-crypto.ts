import "server-only";
import { z } from "zod";
import { constantTimeEqualStrings, hmacSha256Hex } from "@/lib/mac";
import {
  isOnCurve,
  modPow,
  pointAdd,
  randomScalar,
  scalarMultiply,
  type EllipticCurve,
  type EllipticPoint,
} from "@/lib/ecc";
import type { EncryptedSupportMessageV2, Role } from "@/lib/db/schema";

export type SupportMessageContext = {
  libraryId: string;
  issueId: string;
  messageId: string;
  senderId: string;
  issueOwnerId: string;
  senderRole: Role;
  createdAt: Date;
};

const P = BigInt("0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff");
const CURVE: EllipticCurve = {
  p: P,
  a: P - 3n,
  b: BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b"),
  generator: {
    x: BigInt("0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296"),
    y: BigInt("0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5"),
  },
};
const ORDER = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
const POINT_BYTES = 33;
const CIPHERTEXT_BLOCK_BYTES = POINT_BYTES * 2;
const PLAINTEXT_BLOCK_BYTES = 24;
const MAX_PLAINTEXT_BYTES = 8000;
const textEncoder = new TextEncoder();

const EccElGamalEnvelopeSchema = z.object({
  version: z.literal(2),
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

type DerElement = { tag: number; value: Uint8Array; end: number };

function readDerElement(bytes: Uint8Array, offset: number): DerElement {
  if (offset + 2 > bytes.length) throw new Error("Malformed support ECC key encoding.");
  const tag = bytes[offset];
  let length = bytes[offset + 1];
  let valueStart = offset + 2;
  if (length & 0x80) {
    const lengthBytes = length & 0x7f;
    if (lengthBytes === 0 || lengthBytes > 4 || valueStart + lengthBytes > bytes.length) {
      throw new Error("Malformed support ECC key length.");
    }
    length = 0;
    for (let index = 0; index < lengthBytes; index++) {
      length = length * 256 + bytes[valueStart + index];
    }
    valueStart += lengthBytes;
  }
  const end = valueStart + length;
  if (end > bytes.length) throw new Error("Truncated support ECC key.");
  return { tag, value: bytes.subarray(valueStart, end), end };
}

function derChildren(sequence: Uint8Array): DerElement[] {
  const children: DerElement[] = [];
  let offset = 0;
  while (offset < sequence.length) {
    const child = readDerElement(sequence, offset);
    children.push(child);
    offset = child.end;
  }
  return children;
}

function privateScalarFromBytes(encoded: Uint8Array): bigint {
  if (encoded.length === 32) return bytesToBigInt(encoded);

  const pkcs8 = readDerElement(encoded, 0);
  if (pkcs8.tag !== 0x30 || pkcs8.end !== encoded.length) {
    throw new Error("SUPPORT_ECC_PRIVATE_KEY_B64 must contain a 32-byte scalar or a P-256 PKCS#8 key.");
  }
  const privateKeyOctets = derChildren(pkcs8.value).find((element) => element.tag === 0x04);
  if (!privateKeyOctets) throw new Error("P-256 private scalar is missing from the support key.");
  const ecPrivateKey = readDerElement(privateKeyOctets.value, 0);
  if (ecPrivateKey.tag !== 0x30 || ecPrivateKey.end !== privateKeyOctets.value.length) {
    throw new Error("Malformed P-256 private key.");
  }
  const scalarOctets = derChildren(ecPrivateKey.value).find(
    (element) => element.tag === 0x04 && element.value.length === 32,
  );
  if (!scalarOctets) throw new Error("P-256 private scalar is missing from the support key.");
  return bytesToBigInt(scalarOctets.value);
}

function getPrivateScalar(): bigint {
  const encoded = process.env.SUPPORT_ECC_PRIVATE_KEY_B64;
  if (!encoded) {
    throw new Error("SUPPORT_ECC_PRIVATE_KEY_B64 is required. Run npm run db:generate-support-key and configure the output.");
  }
  const scalar = privateScalarFromBytes(Buffer.from(encoded, "base64"));
  if (scalar <= 0n || scalar >= ORDER) throw new Error("The support ECC private scalar is out of range.");
  return scalar;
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

function eccMacInput(envelope: Omit<EncryptedSupportMessageV2, "mac">, context: string): string {
  return JSON.stringify([envelope.version, envelope.plaintextLength, envelope.ciphertext, context]);
}

export function encryptSupportMessage(
  plaintext: string,
  context: SupportMessageContext,
): EncryptedSupportMessageV2 {
  const privateScalar = getPrivateScalar();
  const recipientPublicKey = scalarMultiply(CURVE, privateScalar);
  if (!recipientPublicKey) throw new Error("The support ECC private key produced an invalid public key.");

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
    const sharedPoint = scalarMultiply(CURVE, ephemeralScalar, recipientPublicKey);
    if (!ephemeralPoint || !sharedPoint) throw new Error("ECC encryption generated an invalid point.");

    encryptedPoints.push(encodePoint(ephemeralPoint), encodePoint(pointAdd(CURVE, messagePoint, sharedPoint)));
    sharedPoints.push(encodePoint(sharedPoint));
  }

  const envelopeWithoutMac = {
    version: 2 as const,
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
  const envelope = EccElGamalEnvelopeSchema.parse(candidate);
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
): string {
  if (typeof candidate !== "object" || candidate === null || !("version" in candidate)) {
    throw new Error("Unsupported support message envelope.");
  }
  if (candidate.version === 1) {
    throw new Error("This legacy AES-GCM message is unavailable in the ECC-only project build.");
  }
  if (candidate.version === 2) {
    return decryptVersion2(candidate, context, getPrivateScalar());
  }
  throw new Error("Unsupported support message envelope version.");
}

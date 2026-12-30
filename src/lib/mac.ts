/**
 * From-scratch HMAC-SHA256 and HMAC-SHA1 (RFC 2104).
 * SHA-256 is imported from our pure FIPS 180-4 implementation in password-hash.ts;
 * SHA-1 (FIPS 180-4 / RFC 3174) is implemented here so TOTP works reliably in all
 * authenticator apps (including Google Authenticator and Microsoft Authenticator).
 *
 * Uses no built-in HMAC/hashing/encryption libraries.
 */

import { sha256Bytes } from "@/lib/password-hash";

const BLOCK_SIZE = 64;
const IPAD = 0x36;
const OPAD = 0x5c;
const textEncoder = new TextEncoder();

function toBytes(input: string | Uint8Array): Uint8Array {
  return typeof input === "string" ? textEncoder.encode(input) : input;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function rotl(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

export function constantTimeEqualStrings(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Pure from-scratch SHA-1 digest (20 bytes) for RFC 6238 TOTP compatibility.
 */
export function sha1Bytes(data: Uint8Array): Uint8Array {
  const bitLength = BigInt(data.length) * 8n;
  const paddedLength = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(data);
  padded[data.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Number(bitLength >> 32n) >>> 0, false);
  view.setUint32(paddedLength - 4, Number(bitLength & 0xffffffffn) >>> 0, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Uint32Array(80);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i++) {
      w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f = 0;
      let k = 0;
      if (i < 20) {
        f = ((b & c) | (~b & d)) >>> 0;
        k = 0x5a827999;
      } else if (i < 40) {
        f = (b ^ c ^ d) >>> 0;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = ((b & c) | (b & d) | (c & d)) >>> 0;
        k = 0x8f1bbcdc;
      } else {
        f = (b ^ c ^ d) >>> 0;
        k = 0xca62c1d6;
      }

      const temp = (rotl(a, 5) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const digest = new Uint8Array(20);
  writeUint32BE(digest, 0, h0);
  writeUint32BE(digest, 4, h1);
  writeUint32BE(digest, 8, h2);
  writeUint32BE(digest, 12, h3);
  writeUint32BE(digest, 16, h4);
  return digest;
}

function hmacBytes(
  hashFn: (input: Uint8Array) => Uint8Array,
  key: Uint8Array,
  message: Uint8Array,
): Uint8Array {
  const normalizedKey = new Uint8Array(BLOCK_SIZE);
  if (key.length > BLOCK_SIZE) {
    normalizedKey.set(hashFn(key));
  } else {
    normalizedKey.set(key);
  }

  const innerInput = new Uint8Array(BLOCK_SIZE + message.length);
  const outerPad = new Uint8Array(BLOCK_SIZE);
  for (let i = 0; i < BLOCK_SIZE; i++) {
    innerInput[i] = normalizedKey[i] ^ IPAD;
    outerPad[i] = normalizedKey[i] ^ OPAD;
  }
  innerInput.set(message, BLOCK_SIZE);

  const innerHash = hashFn(innerInput);
  const outerInput = new Uint8Array(BLOCK_SIZE + innerHash.length);
  outerInput.set(outerPad, 0);
  outerInput.set(innerHash, BLOCK_SIZE);

  return hashFn(outerInput);
}

export function hmacSha1Bytes(key: Uint8Array, message: Uint8Array): Uint8Array {
  return hmacBytes(sha1Bytes, key, message);
}

export function hmacSha1Hex(key: string | Uint8Array, message: string | Uint8Array): string {
  return bytesToHex(hmacSha1Bytes(toBytes(key), toBytes(message)));
}

export function hmacSha256Bytes(key: Uint8Array, message: Uint8Array): Uint8Array {
  return hmacBytes(sha256Bytes, key, message);
}

export function hmacSha256Hex(key: string | Uint8Array, message: string | Uint8Array): string {
  return bytesToHex(hmacSha256Bytes(toBytes(key), toBytes(message)));
}

export function verifyHmacSha256Hex(
  key: string | Uint8Array,
  message: string | Uint8Array,
  expectedHex: string,
): boolean {
  const actual = hmacSha256Hex(key, message);
  return constantTimeEqualStrings(actual, expectedHex.toLowerCase());
}

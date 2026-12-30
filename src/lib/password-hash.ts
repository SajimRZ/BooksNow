/**
 * From-scratch SHA-256 (FIPS 180-4) salted password hashing.
 * Based on the SHA-256 algorithm from reference/23301589_ahmedreazashrafi_447_lab5.py,
 * hardened with a per-user random salt, key stretching, and constant-time comparison.
 *
 * Uses no built-in hashing/encryption library functions; only
 * `globalThis.crypto.getRandomValues` is used for CSPRNG salt generation.
 * Compatible with Next.js Server Components, Route Handlers, Server Actions, and Edge.
 *
 * Stored format: `<saltHex>:<iterations>:<hashHex>`
 */

const DEFAULT_ITERATIONS = 10_000;
const MAX_ITERATIONS = 1_000_000;
const SALT_BYTES = 16;
const HASHED_PASSWORD_PATTERN = /^[0-9a-f]{32}:(\d+):[0-9a-f]{64}$/i;

// First 32 bits of the fractional parts of the square roots of the first 8 primes.
const INITIAL_HASH = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

// First 32 bits of the fractional parts of the cube roots of the first 64 primes.
const ROUND_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const textEncoder = new TextEncoder();

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function uint32ToHex(value: number): string {
  return (value >>> 0).toString(16).padStart(8, "0");
}

function generateSaltHex(byteLength = SALT_BYTES): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

/**
 * Pure from-scratch SHA-256 (FIPS 180-4) operating on raw bytes.
 */
export function sha256Bytes(data: Uint8Array): Uint8Array {
  const bitLength = BigInt(data.length) * 8n;

  // Pad with a single 0x80 byte, zeros until length ≡ 56 (mod 64), and 64-bit big-endian bit length.
  const paddedLength = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(data);
  padded[data.length] = 0x80;

  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, Number(bitLength >> 32n) >>> 0, false);
  view.setUint32(paddedLength - 4, Number(bitLength & 0xffffffffn) >>> 0, false);

  let h0 = INITIAL_HASH[0];
  let h1 = INITIAL_HASH[1];
  let h2 = INITIAL_HASH[2];
  let h3 = INITIAL_HASH[3];
  let h4 = INITIAL_HASH[4];
  let h5 = INITIAL_HASH[5];
  let h6 = INITIAL_HASH[6];
  let h7 = INITIAL_HASH[7];

  const schedule = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) {
      schedule[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(schedule[i - 15], 7) ^ rotr(schedule[i - 15], 18) ^ (schedule[i - 15] >>> 3);
      const s1 = rotr(schedule[i - 2], 17) ^ rotr(schedule[i - 2], 19) ^ (schedule[i - 2] >>> 10);
      schedule[i] = (schedule[i - 16] + s0 + schedule[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + ROUND_CONSTANTS[i] + schedule[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const digest = new Uint8Array(32);
  writeUint32BE(digest, 0, h0);
  writeUint32BE(digest, 4, h1);
  writeUint32BE(digest, 8, h2);
  writeUint32BE(digest, 12, h3);
  writeUint32BE(digest, 16, h4);
  writeUint32BE(digest, 20, h5);
  writeUint32BE(digest, 24, h6);
  writeUint32BE(digest, 28, h7);
  return digest;
}

/**
 * Pure from-scratch SHA-256 digest returning a 64-character lowercase hex string.
 */
export function sha256Hex(input: string): string {
  return bytesToHex(sha256Bytes(textEncoder.encode(input)));
}

function deriveDigest(password: string, saltHex: string, iterations: number): string {
  let digest = sha256Hex(`${saltHex}:${password}`);
  for (let i = 1; i < iterations; i++) {
    digest = sha256Hex(`${saltHex}:${digest}`);
  }
  return digest;
}

/**
 * Constant-time string comparison to reduce timing side-channel leaks.
 */
function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

export function isHashedPassword(value: string): boolean {
  return HASHED_PASSWORD_PATTERN.test(value);
}

export function hashPassword(
  password: string,
  options: { salt?: string; iterations?: number } = {},
): string {
  const saltHex = (options.salt ?? generateSaltHex()).toLowerCase();
  const iterations = options.iterations ?? DEFAULT_ITERATIONS;
  if (!/^[0-9a-f]{32}$/.test(saltHex)) {
    throw new Error("Password salt must be a 32-character hexadecimal string.");
  }
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) {
    throw new Error(`Password hash iterations must be an integer between 1 and ${MAX_ITERATIONS}.`);
  }

  const digest = deriveDigest(password, saltHex, iterations);
  return `${saltHex}:${iterations}:${digest}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (!stored || !isHashedPassword(stored)) return false;

  const [saltHex, iterationsText, expectedDigest] = stored.split(":");
  const iterations = Number(iterationsText);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) {
    return false;
  }

  const computedDigest = deriveDigest(password, saltHex.toLowerCase(), iterations);
  return constantTimeEqual(computedDigest, expectedDigest.toLowerCase());
}

/**
 * Migrates any legacy plaintext `passwordHash` values in the users collection
 * to salted SHA-256 hashes. Safe to call on every cold start.
 */
export async function hashExistingPasswords(users: {
  find(query: object): { toArray(): Promise<Array<Record<string, unknown>>> };
  updateOne(query: object, update: object): Promise<unknown>;
}): Promise<void> {
  const documents = await users.find({}).toArray();
  for (const document of documents) {
    const value = document.passwordHash;
    if (typeof value === "string" && value.length > 0 && !isHashedPassword(value)) {
      await users.updateOne(
        { _id: document._id },
        { $set: { passwordHash: hashPassword(value) } },
      );
    }
  }
}

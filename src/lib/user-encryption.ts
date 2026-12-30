const USER_FIELDS = ["email", "name", "image", "totpSecret"] as const;
const RSA_PUBLIC_MODULUS = "RSA_PUBLIC_MODULUS";
const RSA_PUBLIC_EXPONENT = "RSA_PUBLIC_EXPONENT";
const RSA_PRIVATE_EXPONENT = "RSA_PRIVATE_EXPONENT";

export type RsaKeyPair = {
  modulus: bigint;
  publicExponent: bigint;
  privateExponent: bigint;
};

function secureRandomBytes(length: number): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(length));
}

function parsePositiveBigInt(value: string | undefined, name: string): bigint {
  if (!value || !/^\d+$/.test(value)) {
    throw new Error(`${name} must be configured as a positive decimal integer.`);
  }
  const parsed = BigInt(value);
  if (parsed <= 1n) throw new Error(`${name} must be greater than 1.`);
  return parsed;
}

export function getRsaKeyPair(): RsaKeyPair {
  const modulus = parsePositiveBigInt(process.env[RSA_PUBLIC_MODULUS], RSA_PUBLIC_MODULUS);
  const publicExponent = parsePositiveBigInt(process.env[RSA_PUBLIC_EXPONENT], RSA_PUBLIC_EXPONENT);
  const privateExponent = parsePositiveBigInt(process.env[RSA_PRIVATE_EXPONENT], RSA_PRIVATE_EXPONENT);
  if (publicExponent >= modulus || privateExponent >= modulus) {
    throw new Error("RSA exponents must be smaller than RSA_PUBLIC_MODULUS.");
  }
  return { modulus, publicExponent, privateExponent };
}

function bitLength(value: bigint): number {
  return value.toString(2).length;
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let factor = base % modulus;
  let power = exponent;
  while (power > 0n) {
    if (power & 1n) result = (result * factor) % modulus;
    factor = (factor * factor) % modulus;
    power >>= 1n;
  }
  return result;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  const hex = Buffer.from(bytes).toString("hex");
  return hex ? BigInt(`0x${hex}`) : 0n;
}

function bigIntToBytes(value: bigint, length: number): Buffer {
  const hex = value.toString(16).padStart(length * 2, "0");
  if (hex.length > length * 2) throw new Error("RSA plaintext block is out of range.");
  return Buffer.from(hex, "hex");
}

function isRsaCiphertext(value: string, key: RsaKeyPair): boolean {
  if (!value) return false;
  const ciphertextWidth = Math.ceil(bitLength(key.modulus) / 4);
  return value.split(".").every((block) => block.length === ciphertextWidth && /^[\da-f]+$/i.test(block));
}

export function encryptRsaText(plaintext: string, key = getRsaKeyPair()): string {
  const safeBlockBytes = Math.floor((bitLength(key.modulus) - 1) / 8);
  const payloadBytes = safeBlockBytes - 2;
  if (payloadBytes < 1) throw new Error("RSA modulus is too small for user-data encryption.");

  const data = Buffer.from(plaintext, "utf8");
  const ciphertextBlocks: string[] = [];
  const ciphertextWidth = Math.ceil(bitLength(key.modulus) / 4);

  for (let offset = 0; offset < data.length || (data.length === 0 && offset === 0); offset += payloadBytes) {
    const chunk = data.subarray(offset, Math.min(offset + payloadBytes, data.length));
    const encoded = Buffer.alloc(safeBlockBytes);
    encoded.writeUInt16BE(chunk.length, 0);
    chunk.copy(encoded, safeBlockBytes - chunk.length);

    const message = bytesToBigInt(encoded);
    if (message >= key.modulus) throw new Error("RSA plaintext block is out of range.");
    ciphertextBlocks.push(modPow(message, key.publicExponent, key.modulus).toString(16).padStart(ciphertextWidth, "0"));
    if (data.length === 0) break;
  }

  return ciphertextBlocks.join(".");
}

export function decryptRsaText(ciphertext: string, key = getRsaKeyPair()): string {
  if (!isRsaCiphertext(ciphertext, key)) return ciphertext;

  const safeBlockBytes = Math.floor((bitLength(key.modulus) - 1) / 8);
  const ciphertextWidth = Math.ceil(bitLength(key.modulus) / 4);
  const decoded: Buffer[] = [];

  for (const block of ciphertext.split(".")) {
    if (block.length !== ciphertextWidth || !/^[\da-f]+$/i.test(block)) {
      throw new Error("Stored RSA ciphertext is malformed.");
    }
    const encrypted = BigInt(`0x${block}`);
    if (encrypted >= key.modulus) throw new Error("Stored RSA ciphertext is out of range.");
    const plaintext = bigIntToBytes(modPow(encrypted, key.privateExponent, key.modulus), safeBlockBytes);
    const length = plaintext.readUInt16BE(0);
    if (length > safeBlockBytes - 2) throw new Error("Stored RSA plaintext block is malformed.");
    decoded.push(plaintext.subarray(safeBlockBytes - length, safeBlockBytes));
  }

  return Buffer.concat(decoded).toString("utf8");
}

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

function extendedGcd(a: bigint, b: bigint): [bigint, bigint, bigint] {
  if (b === 0n) return [a, 1n, 0n];
  const [divisor, x, y] = extendedGcd(b, a % b);
  return [divisor, y, x - (a / b) * y];
}

function modularInverse(value: bigint, modulus: bigint): bigint {
  const [divisor, inverse] = extendedGcd(value, modulus);
  if (divisor !== 1n) throw new Error("RSA public exponent has no modular inverse.");
  return ((inverse % modulus) + modulus) % modulus;
}

function randomBelow(limit: bigint): bigint {
  const byteLength = Math.ceil(bitLength(limit) / 8);
  const excessBits = byteLength * 8 - bitLength(limit);
  while (true) {
    const bytes = secureRandomBytes(byteLength);
    if (excessBits) bytes[0] &= 0xff >>> excessBits;
    const value = bytesToBigInt(bytes);
    if (value < limit) return value;
  }
}

function isProbablePrime(candidate: bigint, rounds = 32): boolean {
  const smallPrimes = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n];
  if (candidate < 2n) return false;
  for (const prime of smallPrimes) {
    if (candidate === prime) return true;
    if (candidate % prime === 0n) return false;
  }

  let oddPart = candidate - 1n;
  let powersOfTwo = 0;
  while ((oddPart & 1n) === 0n) {
    oddPart >>= 1n;
    powersOfTwo++;
  }

  for (let round = 0; round < rounds; round++) {
    const base = randomBelow(candidate - 3n) + 2n;
    let witness = modPow(base, oddPart, candidate);
    if (witness === 1n || witness === candidate - 1n) continue;
    let passed = false;
    for (let power = 1; power < powersOfTwo; power++) {
      witness = (witness * witness) % candidate;
      if (witness === candidate - 1n) {
        passed = true;
        break;
      }
    }
    if (!passed) return false;
  }
  return true;
}

function generatePrime(bits: number): bigint {
  while (true) {
    const bytes = secureRandomBytes(Math.ceil(bits / 8));
    const excessBits = bytes.length * 8 - bits;
    if (excessBits) bytes[0] &= 0xff >>> excessBits;
    bytes[0] |= 1 << (7 - excessBits);
    bytes[bytes.length - 1] |= 1;
    const candidate = bytesToBigInt(bytes);
    if (isProbablePrime(candidate)) return candidate;
  }
}

export function generateRsaKeyPair(bits = 2048): RsaKeyPair {
  if (!Number.isInteger(bits) || bits < 256 || bits % 2 !== 0) {
    throw new Error("RSA key size must be an even integer of at least 256 bits.");
  }

  const publicExponent = 65537n;
  while (true) {
    const p = generatePrime(bits / 2);
    const q = generatePrime(bits / 2);
    if (p === q) continue;
    const modulus = p * q;
    if (bitLength(modulus) !== bits) continue;
    const totient = (p - 1n) * (q - 1n);
    if (gcd(publicExponent, totient) !== 1n) continue;
    return {
      modulus,
      publicExponent,
      privateExponent: modularInverse(publicExponent, totient),
    };
  }
}

function encryptUserValue(value: string | null): string | null {
  if (value === null) return null;
  const key = getRsaKeyPair();
  if (isRsaCiphertext(value, key)) return value;
  return encryptRsaText(value, key);
}

function decryptUserValue(value: string | null): string | null {
  if (value === null) return null;
  return decryptRsaText(value);
}

function encodeUserFields<T extends Record<string, unknown>>(record: T): T {
  const encoded: Record<string, unknown> = { ...record };
  for (const field of USER_FIELDS) {
    if (typeof encoded[field] === "string") {
      const value = encoded[field] as string;
      encoded[field] = encryptUserValue(field === "email" ? value.toLowerCase() : value);
    }
  }
  return encoded as T;
}

function decodeUserFields<T extends Record<string, unknown>>(record: T | null): T | null {
  if (!record) return null;
  const decoded: Record<string, unknown> = { ...record };
  for (const field of USER_FIELDS) {
    if (typeof decoded[field] === "string") decoded[field] = decryptUserValue(decoded[field] as string);
  }
  return decoded as T;
}

function encodeEmailQuery(value: unknown): unknown {
  if (typeof value === "string") return encryptRsaText(value.toLowerCase());
  if (Array.isArray(value)) return value.map(encodeEmailQuery);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([operator, operand]) => [operator, encodeEmailQuery(operand)]));
  }
  return value;
}

function encodeUserQuery<T>(query: T): T {
  if (!query || typeof query !== "object" || Array.isArray(query)) return query;
  const encoded = { ...(query as Record<string, unknown>) };
  if ("email" in encoded) encoded.email = encodeEmailQuery(encoded.email);
  return encoded as T;
}

function encodeUserUpdate<T>(update: T): T {
  if (!update || typeof update !== "object" || Array.isArray(update)) return update;
  const encoded: Record<string, unknown> = {};
  for (const [operator, fields] of Object.entries(update as Record<string, unknown>)) {
    if (fields && typeof fields === "object" && !Array.isArray(fields)) {
      encoded[operator] = encodeUserFields(fields as Record<string, unknown>);
    } else {
      encoded[operator] = fields;
    }
  }
  return encoded as T;
}

export function protectUserCollection<T extends object>(collection: T): T {
  return new Proxy(collection, {
    get(target, property) {
      const method = Reflect.get(target, property, target);
      if (typeof method !== "function") return method;

      if (property === "findOne") {
        return async (query: unknown, ...args: unknown[]) =>
          decodeUserFields(await Reflect.apply(method, target, [encodeUserQuery(query), ...args]));
      }
      if (property === "findOneAndUpdate") {
        return async (query: unknown, update: unknown, ...args: unknown[]) =>
          decodeUserFields(await Reflect.apply(method, target, [encodeUserQuery(query), encodeUserUpdate(update), ...args]));
      }
      if (property === "find") {
        return (query: unknown, ...args: unknown[]) => {
          const cursor = Reflect.apply(method, target, [encodeUserQuery(query), ...args]);
          const protectedCursor = new Proxy(cursor, {
            get(cursorTarget, cursorProperty) {
              const cursorMethod = Reflect.get(cursorTarget, cursorProperty, cursorTarget);
              if (cursorProperty === "toArray" && typeof cursorMethod === "function") {
                return async (...cursorArgs: unknown[]) => {
                  const documents: unknown = await Reflect.apply(cursorMethod, cursorTarget, cursorArgs);
                  if (!Array.isArray(documents)) throw new Error("The user cursor returned an invalid result.");
                  return documents.map((doc: unknown) => {
                    if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
                      throw new Error("The database returned an invalid user document.");
                    }
                    return decodeUserFields(doc as Record<string, unknown>);
                  });
                };
              }
              if (cursorProperty === "next" && typeof cursorMethod === "function") {
                return async (...cursorArgs: unknown[]) =>
                  decodeUserFields(await Reflect.apply(cursorMethod, cursorTarget, cursorArgs));
              }
              if (typeof cursorMethod === "function") {
                return (...cursorArgs: unknown[]) => {
                  const result = Reflect.apply(cursorMethod, cursorTarget, cursorArgs);
                  return result === cursorTarget ? protectedCursor : result;
                };
              }
              return cursorMethod;
            },
          });
          return protectedCursor;
        };
      }
      if (property === "insertOne") {
        return (document: unknown, ...args: unknown[]) =>
          Reflect.apply(method, target, [encodeUserFields(document as Record<string, unknown>), ...args]);
      }
      if (property === "insertMany") {
        return (documents: unknown[], ...args: unknown[]) =>
          Reflect.apply(method, target, [documents.map((document) => encodeUserFields(document as Record<string, unknown>)), ...args]);
      }
      if (property === "updateOne" || property === "updateMany") {
        return (query: unknown, update: unknown, ...args: unknown[]) =>
          Reflect.apply(method, target, [encodeUserQuery(query), encodeUserUpdate(update), ...args]);
      }
      return method.bind(target);
    },
  });
}

export async function encryptExistingUserFields(users: {
  find(query: object): { toArray(): Promise<Array<Record<string, unknown>>> };
  updateOne(query: object, update: object): Promise<unknown>;
}): Promise<void> {
  const key = getRsaKeyPair();
  const documents = await users.find({}).toArray();
  for (const document of documents) {
    const fields: Record<string, unknown> = {};
    for (const field of USER_FIELDS) {
      const value = document[field];
      if (typeof value === "string" && !isRsaCiphertext(value, key)) {
        fields[field] = encryptUserValue(field === "email" ? value.toLowerCase() : value);
      }
    }
    if (Object.keys(fields).length) await users.updateOne({ _id: document._id }, { $set: fields });
  }
}

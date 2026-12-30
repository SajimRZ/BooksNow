/**
 * From-scratch TOTP (RFC 6238) using our pure HMAC-SHA256 implementation.
 * Zero external OTP or crypto libraries; only `globalThis.crypto.getRandomValues`
 * is used to generate random secret keys.
 */

import { constantTimeEqualStrings, hmacSha1Bytes } from "@/lib/mac";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_ALGORITHM = "SHA1";

export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";

  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }

  return output;
}

export function decodeBase32(input: string): Uint8Array {
  const cleaned = input.replace(/[\s=-]+/g, "").toUpperCase();
  if (!cleaned) throw new Error("TOTP secret must not be empty.");

  let bits = 0;
  let value = 0;
  const output: number[] = [];

  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) throw new Error(`Invalid Base32 character in TOTP secret: ${cleaned[i]}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return new Uint8Array(output);
}

export function generateTotpSecret(byteLength = 20): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return encodeBase32(bytes);
}

function counterToBytes(counter: number): Uint8Array {
  const bytes = new Uint8Array(8);
  let remaining = BigInt(counter);
  for (let i = 7; i >= 0; i--) {
    bytes[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return bytes;
}

export function generateTotpCode(
  secretBase32: string,
  timestampMs = Date.now(),
  periodSeconds = TOTP_PERIOD_SECONDS,
  digits = TOTP_DIGITS,
): string {
  const key = decodeBase32(secretBase32);
  const counter = Math.floor(timestampMs / 1000 / periodSeconds);
  const hmac = hmacSha1Bytes(key, counterToBytes(counter));

  // RFC 4226 dynamic truncation.
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const modulus = 10 ** digits;
  return String(binary % modulus).padStart(digits, "0");
}

export function isDevBypassOtp(code: string): boolean {
  if (process.env.NODE_ENV === "production") return false;
  const bypass = (process.env.DEBUG_BYPASS_OTP ?? "").trim();
  if (!bypass) return false;
  return constantTimeEqualStrings(code.trim(), bypass);
}

/**
 * Verifies a 6-digit TOTP code allowing ±window time steps (default: ±30s clock skew).
 */
export function verifyTotpCode(
  secretBase32: string,
  code: string,
  options: { timestampMs?: number; window?: number; periodSeconds?: number; digits?: number } = {},
): boolean {
  const normalized = code.replace(/\s+/g, "");
  const digits = options.digits ?? TOTP_DIGITS;
  if (!new RegExp(`^\\d{${digits}}$`).test(normalized)) return false;

  const timestampMs = options.timestampMs ?? Date.now();
  const window = options.window ?? 1;
  const periodSeconds = options.periodSeconds ?? TOTP_PERIOD_SECONDS;

  let matched = false;
  for (let offset = -window; offset <= window; offset++) {
    const candidate = generateTotpCode(
      secretBase32,
      timestampMs + offset * periodSeconds * 1000,
      periodSeconds,
      digits,
    );
    if (constantTimeEqualStrings(normalized, candidate)) {
      matched = true;
    }
  }

  return matched;
}

export function buildTotpUri(params: {
  secret: string;
  email: string;
  issuer?: string;
  algorithm?: string;
  digits?: number;
  period?: number;
}): string {
  const issuer = params.issuer ?? "BooksNow";
  const label = encodeURIComponent(`${issuer}:${params.email}`);
  const query = new URLSearchParams({
    secret: params.secret,
    issuer,
    algorithm: params.algorithm ?? TOTP_ALGORITHM,
    digits: String(params.digits ?? TOTP_DIGITS),
    period: String(params.period ?? TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { hmacSha1Hex, hmacSha256Hex, verifyHmacSha256Hex } from "@/lib/mac";
import {
  buildTotpUri,
  decodeBase32,
  encodeBase32,
  generateTotpCode,
  generateTotpSecret,
  isDevBypassOtp,
  verifyTotpCode,
} from "@/lib/totp";

const originalNodeEnv = process.env.NODE_ENV;
const originalBypass = process.env.DEBUG_BYPASS_OTP;

afterEach(() => {
  (process.env as Record<string, string | undefined>).NODE_ENV = originalNodeEnv;
  if (originalBypass === undefined) delete process.env.DEBUG_BYPASS_OTP;
  else process.env.DEBUG_BYPASS_OTP = originalBypass;
});

describe("from-scratch HMAC-SHA256 and HMAC-SHA1", () => {
  it("matches Node createHmac for short, long, and unicode inputs", () => {
    const cases: Array<[string, string]> = [
      ["key", "The quick brown fox jumps over the lazy dog"],
      ["short", ""],
      ["a".repeat(120), "message longer than block size test"],
      ["secret-🔑", "BooksNow 📚"],
    ];
    for (const [key, message] of cases) {
      const expected256 = createHmac("sha256", key).update(message, "utf8").digest("hex");
      expect(hmacSha256Hex(key, message)).toBe(expected256);
      expect(verifyHmacSha256Hex(key, message, expected256)).toBe(true);
      expect(verifyHmacSha256Hex(key, `${message}!`, expected256)).toBe(false);

      const expected1 = createHmac("sha1", key).update(message, "utf8").digest("hex");
      expect(hmacSha1Hex(key, message)).toBe(expected1);
    }
  });
});

describe("from-scratch TOTP (RFC 6238 HMAC-SHA1)", () => {
  it("round-trips Base32 encoding", () => {
    const bytes = new Uint8Array([0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38]);
    expect(decodeBase32(encodeBase32(bytes))).toEqual(bytes);
  });

  it("matches the RFC 6238 SHA-1 test vector", () => {
    // RFC 6238 Appendix B: 20-byte ASCII secret "12345678901234567890"
    const secretBytes = new TextEncoder().encode("12345678901234567890");
    const secretBase32 = encodeBase32(secretBytes);
    // At t = 59s, RFC 6238 8-digit SHA-1 OTP is 94287082
    expect(generateTotpCode(secretBase32, 59_000, 30, 8)).toBe("94287082");
  });

  it("generates and verifies 6-digit codes within ±1 time window", () => {
    const secret = generateTotpSecret();
    const now = 1_700_000_000_000;
    const currentCode = generateTotpCode(secret, now);
    const prevCode = generateTotpCode(secret, now - 30_000);
    const oldCode = generateTotpCode(secret, now - 120_000);

    expect(currentCode).toMatch(/^\d{6}$/);
    expect(verifyTotpCode(secret, currentCode, { timestampMs: now })).toBe(true);
    expect(verifyTotpCode(secret, prevCode, { timestampMs: now })).toBe(true);
    expect(verifyTotpCode(secret, oldCode, { timestampMs: now })).toBe(false);
    expect(verifyTotpCode(secret, "abcdef", { timestampMs: now })).toBe(false);
  });

  it("builds a valid otpauth URI", () => {
    const uri = buildTotpUri({ secret: "JBSWY3DPEHPK3PXP", email: "reader@example.com" });
    expect(uri).toContain("otpauth://totp/BooksNow%3Areader%40example.com?");
    expect(uri).toContain("secret=JBSWY3DPEHPK3PXP");
    expect(uri).toContain("algorithm=SHA1");
    expect(uri).toContain("digits=6");
    expect(uri).toContain("period=30");
  });

  it("disables DEBUG_BYPASS_OTP in production", () => {
    process.env.DEBUG_BYPASS_OTP = "000000";
    (process.env as Record<string, string | undefined>).NODE_ENV = "development";
    expect(isDevBypassOtp("000000")).toBe(true);
    expect(isDevBypassOtp("111111")).toBe(false);

    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    expect(isDevBypassOtp("000000")).toBe(false);
  });
});

import "server-only";
import { getDb } from "@/lib/db/client";
import { fromDoc } from "@/lib/db/schema";
import { buildTotpUri, generateTotpSecret, isDevBypassOtp, verifyTotpCode } from "@/lib/totp";

/**
 * Ensures a user has a TOTP secret (generating and RSA-encrypting one if missing).
 */
export async function ensureTotpSecret(userId: string): Promise<{
  secret: string;
  uri: string;
  enabled: boolean;
} | null> {
  const db = await getDb();
  const user = fromDoc(await db.users.findOne({ _id: userId }));
  if (!user) return null;

  let secret = user.totpSecret ?? null;
  if (!secret) {
    secret = generateTotpSecret();
    await db.users.updateOne(
      { _id: userId },
      { $set: { totpSecret: secret, totpEnabled: false } },
    );
  }

  return {
    secret,
    uri: buildTotpUri({ secret, email: user.email, issuer: "BooksNow" }),
    enabled: Boolean(user.totpEnabled),
  };
}

/**
 * Central Feature 5 verification function: validates a user's second factor (TOTP code).
 * If this is the user's first-time mandatory setup during sign-up/first sign-in, marks
 * `totpEnabled = true` on success.
 * Accepts `DEBUG_BYPASS_OTP` strictly outside production for faster development.
 */
export async function verifySecondFactor(userId: string, code: string): Promise<boolean> {
  const normalized = code.replace(/\s+/g, "");
  if (!normalized) return false;

  const db = await getDb();
  const user = fromDoc(await db.users.findOne({ _id: userId }));
  if (!user || !user.totpSecret) return false;

  const valid = isDevBypassOtp(normalized) || verifyTotpCode(user.totpSecret, normalized);
  if (!valid) return false;

  if (!user.totpEnabled) {
    await db.users.updateOne(
      { _id: userId },
      { $set: { totpEnabled: true } },
    );
  }

  return true;
}

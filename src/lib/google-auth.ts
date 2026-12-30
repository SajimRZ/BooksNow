import "server-only";
import { OAuth2Client } from "google-auth-library";
import { getDb, newId } from "@/lib/db/client";
import { fromDoc } from "@/lib/db/schema";
import { ensureDefaultMembership } from "@/lib/tenancy";
import { generateTotpSecret } from "@/lib/totp";

export type GoogleVerifiedUser = {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  totpEnabled: boolean;
};

export function getGoogleClientId(): string | undefined {
  const clientId = (process.env.GOOGLE_CLIENT_ID ?? process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? "").trim();
  return clientId || undefined;
}

export async function verifyAndUpsertGoogleUser(idToken: string): Promise<GoogleVerifiedUser | null> {
  const clientId = getGoogleClientId();
  if (!clientId) {
    throw new Error("Google Sign-In is not configured. Set NEXT_PUBLIC_GOOGLE_CLIENT_ID in .env.local.");
  }

  const client = new OAuth2Client(clientId);
  const ticket = await client.verifyIdToken({
    idToken,
    audience: clientId,
  });
  const payload = ticket.getPayload();
  if (!payload?.sub || !payload.email || payload.email_verified === false) {
    return null;
  }

  const email = payload.email.toLowerCase();
  const db = await getDb();
  const existing = fromDoc(await db.users.findOne({ email }));
  const now = new Date();

  if (existing) {
    await db.users.updateOne(
      { _id: existing.id },
      {
        $set: {
          name: existing.name ?? payload.name ?? null,
          image: existing.image ?? payload.picture ?? null,
          lastSeenAt: now,
        },
      },
    );
    return {
      id: existing.id,
      email: existing.email,
      name: existing.name ?? payload.name ?? null,
      image: existing.image ?? payload.picture ?? null,
      totpEnabled: Boolean(existing.totpEnabled),
    };
  }

  const userId = newId();
  const name = payload.name ?? null;
  const image = payload.picture ?? null;
  await db.users.insertOne({
    _id: userId,
    email,
    name,
    image,
    passwordHash: null,
    totpSecret: generateTotpSecret(),
    totpEnabled: false,
    isDemo: false,
    lastSeenAt: now,
    createdAt: now,
  });
  await ensureDefaultMembership(db, userId, "member");

  return { id: userId, email, name, image, totpEnabled: false };
}

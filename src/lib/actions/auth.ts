"use server";

import { AuthError } from "next-auth";
import { signIn, signOut } from "@/auth";
import { getDb, newId } from "@/lib/db/client";
import { hashPassword } from "@/lib/password-hash";
import { ensureDefaultMembership } from "@/lib/tenancy";
import { generateTotpSecret } from "@/lib/totp";

type ActionState = { error?: string } | null;

const INVALID_CREDENTIALS_MESSAGE = "email or password incorrect. try again";

export async function signInWithEmail(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const email = String(formData.get("email") ?? "").toLowerCase().trim();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    return { error: INVALID_CREDENTIALS_MESSAGE };
  }

  try {
    // Only redirects to /login/verify when email + password match the database.
    // On success NextAuth throws NEXT_REDIRECT (re-thrown below).
    await signIn("credentials", { email, password, redirectTo: "/login/verify" });
  } catch (error) {
    if (error instanceof AuthError) {
      return { error: INVALID_CREDENTIALS_MESSAGE };
    }
    throw error;
  }
  return { error: INVALID_CREDENTIALS_MESSAGE };
}

export async function signUp(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const name = String(formData.get("name") ?? "").trim();
  const email = String(formData.get("email") ?? "").toLowerCase().trim();
  const password = String(formData.get("password") ?? "");

  if (!name || !email || !password) {
    return { error: "All fields are required." };
  }

  const db = await getDb();
  const existing = await db.users.findOne({ email });
  if (existing) {
    return { error: "An account with that email already exists." };
  }

  const userId = newId();
  await db.users.insertOne({
    _id: userId,
    name,
    email,
    image: null,
    passwordHash: hashPassword(password),
    totpSecret: generateTotpSecret(),
    totpEnabled: false,
    isDemo: false,
    lastSeenAt: null,
    createdAt: new Date(),
  });
  await ensureDefaultMembership(db, userId, "member");

  await signIn("credentials", { email, password, redirectTo: "/login/verify" });
  return { error: INVALID_CREDENTIALS_MESSAGE };
}

export async function signOutAction() {
  await signOut({ redirectTo: "/login" });
}

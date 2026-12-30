"use server";

import { signIn, signOut } from "@/auth";
import { getDb, newId } from "@/lib/db/client";
import { hashPassword } from "@/lib/password-hash";

type ActionState = { error?: string };

export async function signInWithEmail(_prevState: ActionState, formData: FormData): Promise<ActionState> {
  const email = String(formData.get("email") ?? "").toLowerCase().trim();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    return { error: "Please enter your email and password." };
  }

  // `redirectTo` triggers a redirect on success (throws), so code below only runs on failure.
  await signIn("credentials", { email, password, redirectTo: "/dashboard" });
  return { error: "Invalid email or password." };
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

  await db.users.insertOne({
    _id: newId(),
    name,
    email,
    image: null,
    passwordHash: hashPassword(password),
    isDemo: false,
    lastSeenAt: null,
    createdAt: new Date(),
  });

  await signIn("credentials", { email, password, redirectTo: "/dashboard" });
  return { error: "Invalid email or password." };
}

export async function signOutAction() {
  await signOut({ redirectTo: "/login" });
}

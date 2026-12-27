"use server";

import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { signIn, signOut } from "@/auth";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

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
  const existing = await db.query.users.findFirst({ where: (u) => eq(u.email, email) });
  if (existing) {
    return { error: "An account with that email already exists." };
  }

  const passwordHash = await bcrypt.hash(password, 10);
  await db.insert(users).values({ name, email, passwordHash });

  await signIn("credentials", { email, password, redirectTo: "/dashboard" });
  return { error: "Invalid email or password." };
}

export async function signOutAction() {
  await signOut({ redirectTo: "/login" });
}

import bcrypt from "bcryptjs";
import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/** `false` turns off demo resets (the nightly job and the button in Library settings). */
export const DEMO_MODE = process.env.DEMO_MODE !== "false";

const PROVIDER = "credentials";

export const { handlers, auth, signIn, signOut } = NextAuth({
  // Sign-in is by email + password. New accounts are created on the sign-up page.
  providers: [
    Credentials({
      id: PROVIDER,
      name: "Email",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        const email = String(credentials?.email ?? "").toLowerCase();
        const password = String(credentials?.password ?? "");
        if (!email || !password) return null;

        const db = await getDb();
        const user = await db.query.users.findFirst({ where: eq(users.email, email) });
        if (!user?.passwordHash) return null;

        const valid = await bcrypt.compare(password, user.passwordHash);
        if (!valid) return null;

        return { id: user.id, email: user.email, name: user.name, image: user.image };
      },
    }),
  ],
  trustHost: true,
  secret:
    process.env.AUTH_SECRET ??
    (process.env.NODE_ENV !== "production" ? "dev-only-insecure-secret-change-me-in-production" : undefined),
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  callbacks: {
    jwt({ token, user, account }) {
      if (user && account) {
        // Sign-in: store who it is and how they signed in.
        token.uid = user.id;
        token.provider = account.provider;
      }
      return token.uid && token.provider === PROVIDER ? token : null;
    },
    session({ session, token }) {
      if (token.uid) session.user.id = token.uid as string;
      return session;
    },
  },
});

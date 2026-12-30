import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { getDb } from "@/lib/db/client";
import { fromDoc } from "@/lib/db/schema";
import { getSessionTimeoutSeconds, isSessionExpired } from "@/lib/auth-session";
import { verifyAndUpsertGoogleUser } from "@/lib/google-auth";
import { verifyPassword } from "@/lib/password-hash";
import { verifySecondFactor } from "@/lib/two-factor";

/** `false` turns off demo resets (the nightly job and the button in Library settings). */
export const DEMO_MODE = process.env.DEMO_MODE !== "false";

const PROVIDER = "credentials";
const GOOGLE_PROVIDER = "google-onetap";
const ALLOWED_PROVIDERS = new Set([PROVIDER, GOOGLE_PROVIDER]);
const SESSION_TIMEOUT_SECONDS = getSessionTimeoutSeconds();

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
        const user = fromDoc(await db.users.findOne({ email }));
        if (!user?.passwordHash) return null;

        const valid = verifyPassword(password, user.passwordHash);
        if (!valid) return null;

        return {
          id: user.id,
          email: user.email,
          name: user.name,
          image: user.image,
          totpEnabled: Boolean(user.totpEnabled),
        };
      },
    }),
    Credentials({
      id: GOOGLE_PROVIDER,
      name: "Google",
      credentials: {
        credential: { label: "Google ID Token", type: "text" },
      },
      async authorize(credentials) {
        const idToken = String(credentials?.credential ?? "").trim();
        if (!idToken) return null;
        return verifyAndUpsertGoogleUser(idToken);
      },
    }),
  ],
  trustHost: true,
  secret:
    process.env.AUTH_SECRET ??
    (process.env.NODE_ENV !== "production" ? "dev-only-insecure-secret-change-me-in-production" : undefined),
  session: { strategy: "jwt", maxAge: SESSION_TIMEOUT_SECONDS },
  pages: { signIn: "/login" },
  callbacks: {
    async jwt({ token, user, account, trigger, session }) {
      const nowSeconds = Math.floor(Date.now() / 1000);
      if (isSessionExpired(token.iat, SESSION_TIMEOUT_SECONDS, nowSeconds)) return null;

      if (user && account) {
        // Sign-in: always require second-factor verification before granting access (Feature 5).
        token.uid = user.id;
        token.provider = account.provider;
        token.twoFactorVerified = false;
        token.iat = nowSeconds;
        token.exp = nowSeconds + SESSION_TIMEOUT_SECONDS;
      } else if (trigger === "update" && session && typeof session === "object" && "totpCode" in session && token.uid) {
        const verified = await verifySecondFactor(String(token.uid), String((session as { totpCode?: unknown }).totpCode ?? ""));
        if (verified) token.twoFactorVerified = true;
      }

      return token.uid && ALLOWED_PROVIDERS.has(String(token.provider)) ? token : null;
    },
    session({ session, token }) {
      if (token.uid) session.user.id = token.uid as string;
      session.user.twoFactorVerified = token.twoFactorVerified !== false;
      return session;
    },
  },
});

import { NextResponse } from "next/server";
import { z } from "zod";
import { signIn } from "@/auth";
import { getGoogleClientId } from "@/lib/google-auth";

const GoogleAuthSchema = z.object({
  token: z.string().min(1),
});

export async function POST(request: Request) {
  if (!getGoogleClientId()) {
    return NextResponse.json(
      { error: "Google Sign-In is not configured. Set NEXT_PUBLIC_GOOGLE_CLIENT_ID in .env.local." },
      { status: 503 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const parsed = GoogleAuthSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Missing Google credential token." }, { status: 400 });
  }

  try {
    const result = await signIn("google-onetap", {
      credential: parsed.data.token,
      redirect: false,
    });
    if (result && typeof result === "object" && "error" in result && result.error) {
      return NextResponse.json({ error: "Google sign-in failed." }, { status: 401 });
    }
    return NextResponse.json({ ok: true, redirectTo: "/login/verify" });
  } catch {
    return NextResponse.json({ error: "Invalid or expired Google token." }, { status: 401 });
  }
}

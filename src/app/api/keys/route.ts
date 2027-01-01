import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getActiveRsaKeyRecord } from "@/lib/key-management";

export async function GET() {
  const record = await getActiveRsaKeyRecord(createServerSupabaseClient());
  if (!record) {
    return Response.json({ error: "No active public key is configured." }, { status: 503 });
  }

  return Response.json(
    {
      keyVersion: record.keyVersion,
      algorithm: "RSA",
      modulus: record.publicModulus,
      exponent: record.publicExponent,
    },
    { headers: { "Cache-Control": "public, max-age=60" } },
  );
}

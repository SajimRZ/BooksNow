import {
  getActiveSupportEccPublicKey,
  SupportEccKeyConfigurationError,
} from "@/lib/support-key-management";

export async function GET() {
  try {
    const publicKey = await getActiveSupportEccPublicKey();
    return Response.json(publicKey, {
      headers: { "Cache-Control": "public, max-age=60" },
    });
  } catch (error) {
    if (error instanceof SupportEccKeyConfigurationError) {
      return Response.json({ error: error.message }, { status: 503 });
    }
    throw error;
  }
}

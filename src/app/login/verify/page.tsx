import { redirect } from "next/navigation";
import { SessionProvider } from "next-auth/react";
import QRCode from "qrcode";
import { auth } from "@/auth";
import { Logo } from "@/components/logo";
import { ensureTotpSecret } from "@/lib/two-factor";
import { VerifyCard } from "./verify-card";

export const metadata = {
  title: "Two-step verification",
};

export default async function VerifyTwoFactorPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  if (session.user.twoFactorVerified !== false) redirect("/dashboard");

  const totp = await ensureTotpSecret(session.user.id);
  if (!totp) redirect("/login");

  const needsSetup = !totp.enabled;
  const qrDataUrl = needsSetup
    ? await QRCode.toDataURL(totp.uri, {
        width: 220,
        margin: 1,
        errorCorrectionLevel: "M",
      })
    : undefined;

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-8 px-4 py-12 sm:px-8">
      <Logo href="/login" />
      <SessionProvider session={session}>
        <VerifyCard
          mode={needsSetup ? "setup" : "verify"}
          qrDataUrl={qrDataUrl}
          secret={needsSetup ? totp.secret : undefined}
        />
      </SessionProvider>
    </div>
  );
}

"use client";

import { useState } from "react";
import { useSession } from "next-auth/react";
import { Copy, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { signOutAction } from "@/lib/actions/auth";

export function VerifyCard({
  mode,
  qrDataUrl,
  secret,
}: {
  mode: "setup" | "verify";
  qrDataUrl?: string;
  secret?: string;
}) {
  const { update } = useSession();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const isSetup = mode === "setup";

  function copySecret() {
    if (!secret) return;
    void navigator.clipboard.writeText(secret).then(
      () => toast.success("Secret key copied"),
      () => toast.error("Could not copy secret key"),
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = code.replace(/\s+/g, "");
    if (!cleaned) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }

    setError(null);
    setPending(true);
    try {
      const updated = await update({ totpCode: cleaned });
      if (updated?.user?.twoFactorVerified) {
        window.location.assign("/dashboard");
        return;
      }
      setError("Invalid or expired code. Check your authenticator app and try again.");
    } catch {
      setError("Could not verify your code. Please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader className="text-center">
        <div className="mx-auto mb-2 flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary">
          <ShieldCheck className="size-5" />
        </div>
        <CardTitle className="font-heading text-2xl">
          {isSetup ? "Set up 2FA" : "Two-step verification"}
        </CardTitle>
        <CardDescription>
          {isSetup
            ? "Scan this QR code with Google Authenticator, Authy, Microsoft Authenticator, or Bitwarden to finish creating your account."
            : "Enter the 6-digit code from your authenticator app to finish signing in."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {isSetup && qrDataUrl && (
          <div className="flex flex-col items-center gap-3 rounded-lg border bg-white p-4">
            {/* Local server-generated data URL; secret never leaves the app. */}
            <img src={qrDataUrl} alt="Authenticator app QR code" width={220} height={220} className="size-52" />
            {secret && (
              <div className="flex w-full items-center gap-2">
                <code className="flex-1 truncate rounded bg-muted px-2 py-1 text-center font-mono text-[11px] text-foreground">
                  {secret}
                </code>
                <Button type="button" variant="outline" size="sm" onClick={copySecret}>
                  <Copy className="size-3.5" />
                </Button>
              </div>
            )}
          </div>
        )}
        {error && (
          <div className="text-center text-sm text-destructive" role="alert">
            {error}
          </div>
        )}
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid gap-2">
            <Label htmlFor="totp-code">
              {isSetup ? "Enter the 6-digit code to activate" : "Verification code"}
            </Label>
            <Input
              id="totp-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="123456"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              maxLength={8}
              className="text-center font-mono text-lg tracking-widest"
              required
            />
          </div>
          <Button type="submit" disabled={pending} className="w-full">
            {pending
              ? "Verifying..."
              : isSetup
                ? "Verify & enable 2FA"
                : "Verify and continue"}
          </Button>
        </form>
        <form action={signOutAction}>
          <Button type="submit" variant="ghost" className="w-full text-xs text-muted-foreground">
            Sign out and use another account
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

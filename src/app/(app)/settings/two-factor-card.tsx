"use client";

import { ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function TwoFactorCard({ enabled }: { enabled: boolean }) {
  return (
    <Card id="two-factor" className="scroll-mt-20">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-5 text-primary" /> Two-step authentication (TOTP)
        </CardTitle>
        <CardDescription>
          Two-step authentication is mandatory for all accounts and is set up automatically during sign-up.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex items-center gap-2 text-sm">
        <span>Status:</span>
        {enabled ? (
          <Badge className="bg-success/15 text-success">Required &amp; Enabled</Badge>
        ) : (
          <Badge variant="outline">Setup required on next sign-in</Badge>
        )}
      </CardContent>
    </Card>
  );
}

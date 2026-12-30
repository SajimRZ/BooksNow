"use client";

import { useActionState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { signUp } from "@/lib/actions/auth";
import { GoogleSignInButton } from "@/components/google-sign-in-button";
import { useI18n } from "@/i18n/client";

export function SignupCard() {
  const { t } = useI18n();
  const [state, formAction, isPending] = useActionState(signUp, null);

  return (
    <Card className="w-full max-w-sm">
      <CardHeader className="text-center">
        <CardTitle className="font-heading text-2xl">{t("signup.createAccount")}</CardTitle>
        <CardDescription>{t("signup.fillIn")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {state?.error && (
          <div className="text-sm text-destructive" role="alert">
            {state.error}
          </div>
        )}
        <form action={formAction} className="space-y-3">
          <div className="grid gap-2">
            <Label htmlFor="name">{t("common.name")}</Label>
            <Input id="name" type="text" name="name" placeholder="Your name" required />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="email">{t("login.email")}</Label>
            <Input id="email" type="email" name="email" placeholder="name@example.com" required />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="password">{t("signup.password")}</Label>
            <Input id="password" type="password" name="password" required />
          </div>
          <Button type="submit" disabled={isPending} className="w-full">
            {isPending ? <span className="flex items-center justify-center gap-2">{t("common.creating")}</span> : t("signup.create")}
          </Button>
        </form>
        <GoogleSignInButton text="signup_with" />
      </CardContent>
    </Card>
  );
}

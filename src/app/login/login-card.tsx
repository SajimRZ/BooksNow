"use client";

import { useActionState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { signInWithEmail } from "@/lib/actions/auth";
import { GoogleSignInButton } from "@/components/google-sign-in-button";
import { useI18n } from "@/i18n/client";

export function LoginCard() {
  const { t } = useI18n();
  const [state, formAction, isPending] = useActionState(signInWithEmail, null);

  return (
    <Card className="w-full max-w-sm">
      <CardHeader className="text-center">
        <CardTitle className="font-heading text-2xl">{t("login.welcome")}</CardTitle>
        <CardDescription>{t("login.signIn")}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <form action={formAction} className="space-y-3">
          <div className="grid gap-2">
            <Label htmlFor="email">{t("login.email")}</Label>
            <Input id="email" type="email" name="email" placeholder="name@example.com" required />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="password">{t("login.password")}</Label>
            <Input id="password" type="password" name="password" required />
          </div>
          <Button type="submit" disabled={isPending} className="w-full">
            {isPending ? <span className="flex items-center justify-center gap-2">{t("common.signingIn")}</span> : t("login.signIn")}
          </Button>
        </form>
        <GoogleSignInButton text="signin_with" />
        <p className="text-center text-sm text-muted-foreground">
          {t("login.noAccount")}{" "}
          <a href="/signup" className="font-medium text-primary underline-offset-4 hover:underline">
            {t("login.signUp")}
          </a>
        </p>
        {state?.error && (
          <p className="text-center text-sm text-red-600 dark:text-red-400" role="alert">
            {state.error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}


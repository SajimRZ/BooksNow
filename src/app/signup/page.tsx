import { redirect } from "next/navigation";
import Link from "next/link";
import { getCurrentUser } from "@/lib/session";
import { Logo } from "@/components/logo";
import { SignupCard } from "./signup-card";
import { LanguageSwitcher } from "@/components/language-switcher";
import { getI18n } from "@/i18n/server";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("signup.metaTitle") };
}

export default async function SignupPage() {
  if (await getCurrentUser()) redirect("/dashboard");
  const { t } = await getI18n();

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-12 sm:px-8">
      <div className="absolute top-4 right-4">
        <LanguageSwitcher withLabel />
      </div>
      <Logo href="/login" className="mb-8" />
      <SignupCard />
      <p className="mt-6 text-center text-xs text-muted-foreground">
        {t("signup.alreadyHaveAccount")}{" "}
        <Link href="/login" className="font-medium text-primary underline-offset-4 hover:underline">
          {t("login.signIn")}
        </Link>
      </p>
    </div>
  );
}

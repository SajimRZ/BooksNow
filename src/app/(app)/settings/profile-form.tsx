"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Save, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/i18n/client";
import { updateProfile } from "@/lib/actions/profile";
import { initials } from "@/lib/format";

type ProfileValues = { name: string; email: string; image: string };

export function ProfileForm({ initial }: { initial: ProfileValues }) {
  const router = useRouter();
  const { t } = useI18n();
  const [values, setValues] = useState(initial);
  const [pending, start] = useTransition();
  const set = (field: keyof ProfileValues) => (event: React.ChangeEvent<HTMLInputElement>) =>
    setValues((current) => ({ ...current, [field]: event.target.value }));

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        start(async () => {
          const result = await updateProfile({ ...values, image: values.image.trim() });
          if (result.ok) {
            toast.success(result.message);
            router.refresh();
          } else {
            toast.error(result.error);
          }
        });
      }}
    >
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <UserRound className="size-5 text-primary" /> {t("settings.profile")}
          </CardTitle>
          <CardDescription>{t("settings.profileBody")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-center gap-3">
            <Avatar className="size-12">
              <AvatarImage src={values.image || undefined} alt={values.name} />
              <AvatarFallback>{initials(values.name)}</AvatarFallback>
            </Avatar>
            <p className="text-sm text-muted-foreground">{values.email}</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <Label htmlFor="profile-name">{t("members.name")}</Label>
              <Input id="profile-name" value={values.name} onChange={set("name")} maxLength={120} required />
            </div>
            <div className="grid content-start gap-1.5">
              <Label htmlFor="profile-email">{t("members.email")}</Label>
              <Input id="profile-email" type="email" value={values.email} onChange={set("email")} maxLength={320} required />
            </div>
            <div className="grid content-start gap-1.5 sm:col-span-2">
              <Label htmlFor="profile-image">{t("settings.profileImage")}</Label>
              <Input
                id="profile-image"
                type="url"
                value={values.image}
                onChange={set("image")}
                placeholder="https://example.com/avatar.jpg"
                maxLength={2048}
              />
              <p className="text-xs text-muted-foreground">{t("settings.profileImageHint")}</p>
            </div>
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : <Save />} {pending ? t("common.saving") : t("common.save")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </form>
  );
}

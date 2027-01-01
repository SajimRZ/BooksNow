"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { AppError } from "@/lib/errors";
import { getDb } from "@/lib/db/client";
import { authorize } from "@/lib/session";
import { issue } from "@/i18n/issues";
import { getI18n } from "@/i18n/server";
import { run } from "./result";

const profileInput = z.object({
  name: z.string().trim().min(1, issue("validation.nameRequired")).max(120),
  email: z.string().trim().toLowerCase().email(issue("validation.email")).max(320),
  image: z
    .string()
    .trim()
    .max(2048)
    .optional()
    .transform((value) => value || null)
    .refine((value) => value === null || /^https?:\/\//.test(value), issue("validation.coverUrl")),
});

export async function updateProfile(input: z.input<typeof profileInput>) {
  return run(async () => {
    const user = await authorize();
    const data = profileInput.parse(input);
    const db = await getDb();
    const emailOwner = await db.users.findOne({ email: data.email });
    if (emailOwner && emailOwner._id !== user.id) throw new AppError("errors.emailInUse");

    const result = await db.users.updateOne(
      { _id: user.id },
      { $set: { name: data.name, email: data.email, image: data.image } },
    );
    if (!result.matchedCount) throw new AppError("errors.signInFirst");

    revalidatePath("/settings");
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return { message: t("actions.changesSaved") };
  });
}

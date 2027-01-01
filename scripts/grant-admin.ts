import { config } from "dotenv";
import { createInterface } from "node:readline/promises";
import { getDb } from "../src/lib/db/client";
import { grantAllLibrariesAdmin, grantLibraryAdmin } from "../src/lib/admin-bootstrap";

config({ path: ".env.local" });

function option(name: string): string {
  const index = process.argv.indexOf(name);
  const value = index >= 0 ? process.argv[index + 1]?.trim() : undefined;
  if (!value || value.startsWith("--")) {
    throw new Error(
      "Usage: npm run db:grant-admin -- --email <account-email> (--library <library-slug> | --all-libraries)",
    );
  }
  return value;
}

async function main() {
  const email = option("--email");
  const allLibraries = process.argv.includes("--all-libraries");
  if (allLibraries && process.argv.includes("--library")) {
    throw new Error("Choose either --all-libraries or --library <slug>, not both.");
  }
  const librarySlug = allLibraries ? undefined : option("--library");
  const scope = allLibraries ? "all current libraries" : `library "${librarySlug}"`;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  let answer: string;
  try {
    answer = await prompt.question(
      `Grant admin to ${email} for ${scope}? Type GRANT ADMIN to confirm: `,
    );
  } finally {
    prompt.close();
  }
  if (answer.trim() !== "GRANT ADMIN") {
    console.log("Cancelled; no changes made.");
    return;
  }

  const db = await getDb();
  if (allLibraries) {
    const result = await grantAllLibrariesAdmin(db, email);
    console.log(
      `Admin access is set for ${result.email} in ${result.libraryNames.length} libraries (${result.grantedCount} granted, ${result.alreadyAdminCount} already admin): ${result.libraryNames.join(", ")}. Sign in with the account's existing password and TOTP code.`,
    );
    return;
  }

  if (!librarySlug) throw new Error("A library slug is required.");
  const result = await grantLibraryAdmin(db, email, librarySlug);
  console.log(
    result.changed
      ? `Granted admin access to ${result.email} for ${result.libraryName}. Use that account's existing password and TOTP code to sign in.`
      : `${result.email} is already an admin for ${result.libraryName}.`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

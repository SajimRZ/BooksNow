import "server-only";
import { newId } from "@/lib/db/client";
import type { DB } from "@/lib/db/client";

type AdminDb = Pick<DB, "users" | "libraries" | "memberships">;

async function findEligibleUser(db: AdminDb, email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) throw new Error("An account email is required.");
  const user = await db.users.findOne({ email: normalizedEmail });
  if (!user) throw new Error(`No account found for ${normalizedEmail}. Sign up first.`);
  if (!user.totpEnabled) {
    throw new Error(`Complete two-factor setup for ${normalizedEmail} before granting admin access.`);
  }
  return { user, normalizedEmail };
}

export async function grantLibraryAdmin(
  db: AdminDb,
  email: string,
  librarySlug: string,
): Promise<{ changed: boolean; email: string; libraryName: string }> {
  const { user, normalizedEmail } = await findEligibleUser(db, email);
  const normalizedLibrarySlug = librarySlug.trim().toLowerCase();
  if (!normalizedLibrarySlug) throw new Error("A library slug is required.");

  const library = await db.libraries.findOne({ slug: normalizedLibrarySlug });
  if (!library) throw new Error(`No library found with slug ${normalizedLibrarySlug}.`);

  const membership = await db.memberships.findOne({
    libraryId: library._id,
    userId: user._id,
  });
  if (!membership) {
    throw new Error(`${normalizedEmail} is not a member of ${library.name}. Sign up and join that library first.`);
  }
  if (membership.role === "admin") {
    return { changed: false, email: normalizedEmail, libraryName: library.name };
  }

  const { matchedCount } = await db.memberships.updateOne(
    { _id: membership._id, libraryId: library._id, userId: user._id },
    { $set: { role: "admin" } },
  );
  if (!matchedCount) {
    throw new Error(`Could not grant admin access to ${normalizedEmail}; the membership changed concurrently.`);
  }
  return { changed: true, email: normalizedEmail, libraryName: library.name };
}

export async function grantAllLibrariesAdmin(
  db: AdminDb,
  email: string,
): Promise<{ email: string; grantedCount: number; alreadyAdminCount: number; libraryNames: string[] }> {
  const { user, normalizedEmail } = await findEligibleUser(db, email);
  const libraries = await db.libraries.find({}).toArray();
  if (!libraries.length) throw new Error("No libraries exist to grant admin access.");

  const memberships = await db.memberships.find({ userId: user._id }).toArray();
  const membershipByLibrary = new Map(memberships.map((membership) => [membership.libraryId, membership]));
  let grantedCount = 0;
  let alreadyAdminCount = 0;

  for (const library of libraries) {
    const membership = membershipByLibrary.get(library._id);
    if (!membership) {
      await db.memberships.insertOne({
        _id: newId(),
        libraryId: library._id,
        userId: user._id,
        role: "admin",
        createdAt: new Date(),
      });
      grantedCount += 1;
      continue;
    }
    if (membership.role === "admin") {
      alreadyAdminCount += 1;
      continue;
    }

    const { matchedCount } = await db.memberships.updateOne(
      { _id: membership._id, libraryId: library._id, userId: user._id },
      { $set: { role: "admin" } },
    );
    if (!matchedCount) {
      throw new Error(`Could not grant admin access to ${normalizedEmail} for ${library.name}; the membership changed concurrently.`);
    }
    grantedCount += 1;
  }

  return {
    email: normalizedEmail,
    grantedCount,
    alreadyAdminCount,
    libraryNames: libraries.map((library) => library.name),
  };
}

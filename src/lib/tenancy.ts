// Tenant (library) helpers shared by pages and the session.
import type { DB } from "@/lib/db/client";
import { newId } from "@/lib/db/client";
import { fromDoc, isDuplicateKeyError, type Library, type Role } from "@/lib/db/schema";

export const LIBRARY_COOKIE = "booksnow-library";

export async function defaultLibrary(db: DB): Promise<Library | null> {
  const doc = await db.libraries.findOne({}, { sort: { createdAt: 1 } });
  return fromDoc(doc);
}

/**
 * Ensures a user has at least one library membership so sign-in never redirects
 * back to /login due to missing tenant access.
 */
export async function ensureDefaultMembership(db: DB, userId: string, role: Role = "member"): Promise<boolean> {
  const existing = await db.memberships.findOne({ userId });
  if (existing) return false;

  const lib = await defaultLibrary(db);
  if (!lib) return false;

  try {
    await db.memberships.insertOne({
      _id: newId(),
      libraryId: lib.id,
      userId,
      role,
      createdAt: new Date(),
    });
    return true;
  } catch (err) {
    if (isDuplicateKeyError(err)) return false;
    throw err;
  }
}

// Tenant (library) helpers shared by pages and the session.
import type { DB } from "@/lib/db/client";
import { fromDoc, type Library } from "@/lib/db/schema";

export const LIBRARY_COOKIE = "booksnow-library";

export async function defaultLibrary(db: DB): Promise<Library | null> {
  const doc = await db.libraries.findOne({}, { sort: { createdAt: 1 } });
  return fromDoc(doc);
}

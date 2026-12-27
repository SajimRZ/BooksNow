/**
 * Prepares the MongoDB database: ensures indexes, then seeds demo data if the catalogue
 * is empty. Pass --reset to wipe everything and re-seed.
 *
 *   npm run db:setup            # create indexes + seed if empty
 *   npm run db:reset            # wipe + re-seed
 *
 * Uses MONGODB_URI from .env (and optional MONGODB_DB).
 */
import "dotenv/config";
import { getDb } from "../src/lib/db/client";
import { seed, seedIfEmpty } from "../src/lib/db/seed";

async function main() {
  const reset = process.argv.includes("--reset");
  const db = await getDb();
  const result = reset ? await seed(db, { reset: true }) : await seedIfEmpty(db);
  console.log(result ? `✓ Seeded ${JSON.stringify(result)}` : "✓ Database already has data, skipped seeding");
  await db.client.close();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

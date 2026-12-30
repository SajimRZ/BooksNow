/**
 * Seeds demo data in Supabase if the catalogue is empty. Pass --reset to wipe and re-seed.
 *
 *   npm run db:setup            # seed if empty (apply the SQL migration first)
 *   npm run db:reset            # wipe + re-seed
 *
 * Requires Supabase settings from .env.local and RSA settings from the local environment.
 */
import "dotenv/config";
import { config } from "dotenv";
import { getDb } from "../src/lib/db/client";
import { seed, seedIfEmpty } from "../src/lib/db/seed";

config({ path: ".env.local" });

async function main() {
  const reset = process.argv.includes("--reset");
  const db = await getDb();
  const result = reset ? await seed(db, { reset: true }) : await seedIfEmpty(db);
  console.log(result ? `✓ Seeded ${JSON.stringify(result)}` : "✓ Database already has data, skipped seeding");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

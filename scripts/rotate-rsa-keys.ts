import { config } from "dotenv";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { createServerSupabaseClient } from "../src/lib/supabase/server";
import {
  decryptVersionedText,
  decryptVersionedUserValue,
  generateRsaKeyPair,
  getRsaCiphertextKeyVersion,
  reencryptUserFieldsForKey,
  type RsaKeyPair,
} from "../src/lib/user-encryption";
import { reencryptReviewBodyForKey } from "../src/lib/review-encryption";
import {
  activateRsaKeyVersion,
  getActiveRsaKeyRecord,
  listPublicRsaKeyRecords,
  loadRsaKeyring,
  registerRsaKeyRecord,
  resolveRsaKeyPairFromRecord,
} from "../src/lib/key-management";

config({ path: ".env.local" });

const USER_FIELDS = ["email", "name", "image", "totpSecret"] as const;
const PAGE_SIZE = 100;

function envKeyName(version: string, suffix: string): string {
  const identifier = version.replace(/^rsa-/, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return `RSA_${identifier}_${suffix}`;
}

function setEnvFileValue(contents: string, name: string, value: string): string {
  const line = `${name}=${value}`;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(`^${escaped}=.*$`, "m");
  if (matcher.test(contents)) return contents.replace(matcher, line);
  return `${contents.trimEnd()}${contents.endsWith("\n") || !contents ? "" : "\n"}${line}\n`;
}

function persistLocalSecrets(values: Record<string, string>): void {
  let contents: string;
  try {
    contents = readFileSync(".env.local", "utf8");
  } catch {
    throw new Error(
      "No .env.local file found. In hosted environments, provision the new private-key secret in the server secret manager before running rotation.",
    );
  }
  for (const [name, value] of Object.entries(values)) {
    contents = setEnvFileValue(contents, name, value);
    process.env[name] = value;
  }
  const temporaryPath = ".env.local.rotation-tmp";
  writeFileSync(temporaryPath, contents, { mode: 0o600 });
  renameSync(temporaryPath, ".env.local");
}

function getStoredPairFromEnvironment(version: string): RsaKeyPair | null {
  const modulus = process.env[envKeyName(version, "PUBLIC_MODULUS")];
  const publicExponent = process.env[envKeyName(version, "PUBLIC_EXPONENT")];
  const privateExponent = process.env[envKeyName(version, "PRIVATE_EXPONENT")];
  if (!modulus || !publicExponent || !privateExponent) return null;
  return {
    modulus: BigInt(modulus),
    publicExponent: BigInt(publicExponent),
    privateExponent: BigInt(privateExponent),
  };
}

function nextKeyVersion(records: Array<{ keyVersion: string }>): string {
  const maximum = records.reduce((highest, record) => {
    const match = /^rsa-v(\d+)(?:-|$)/.exec(record.keyVersion);
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);
  return `rsa-v${maximum + 1}`;
}

async function prepareTargetKey(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  records: Array<{ keyVersion: string; status: string }>,
): Promise<{ version: string; pair: RsaKeyPair }> {
  const preparedRecords = records.filter((record) => record.status === "prepared");
  if (preparedRecords.length > 1) {
    throw new Error("More than one prepared RSA key exists; resolve the staged key records before rotating.");
  }
  const targetVersion = preparedRecords[0]?.keyVersion ?? nextKeyVersion(records);
  const existing = await supabase
    .from("rsa_key_records")
    .select("*")
    .eq("key_version", targetVersion)
    .maybeSingle();
  if (existing.error) throw new Error(`Could not check staged RSA key: ${existing.error.message}`);

  if (existing.data) {
    if (existing.data.status === "revoked") {
      throw new Error(`Cannot resume rotation with revoked key ${targetVersion}.`);
    }
    if (existing.data.status === "retired") {
      throw new Error(`Cannot resume rotation with retired key ${targetVersion}.`);
    }
    if (existing.data.status === "active") {
      return {
        version: targetVersion,
        pair: resolveRsaKeyPairFromRecord(existing.data),
      };
    }
    const record = {
      id: String(existing.data.id),
      keyVersion: String(existing.data.key_version),
      status: existing.data.status,
      publicModulus: String(existing.data.public_modulus),
      publicExponent: String(existing.data.public_exponent),
      encryptedKeyPayload: String(existing.data.encrypted_key_payload),
      createdAt: String(existing.data.created_at),
      activatedAt: existing.data.activated_at ? String(existing.data.activated_at) : null,
      retiredAt: existing.data.retired_at ? String(existing.data.retired_at) : null,
      revokedAt: existing.data.revoked_at ? String(existing.data.revoked_at) : null,
    };
    return { version: targetVersion, pair: resolveRsaKeyPairFromRecord(record) };
  }

  let pair = getStoredPairFromEnvironment(targetVersion);
  if (!pair) {
    if (preparedRecords.length) {
      throw new Error(`The prepared key ${targetVersion} is missing from the server environment.`);
    }
    pair = generateRsaKeyPair();
    persistLocalSecrets({
      [envKeyName(targetVersion, "PUBLIC_MODULUS")]: String(pair.modulus),
      [envKeyName(targetVersion, "PUBLIC_EXPONENT")]: String(pair.publicExponent),
      [envKeyName(targetVersion, "PRIVATE_EXPONENT")]: String(pair.privateExponent),
    });
  }

  const active = await getActiveRsaKeyRecord(supabase);
  if (!active) throw new Error("No active RSA key exists to rotate from.");
  await registerRsaKeyRecord(supabase, pair, {
    keyVersion: targetVersion,
    privateSecretReference: envKeyName(targetVersion, "PRIVATE_EXPONENT"),
    status: "prepared",
  });
  return { version: targetVersion, pair };
}

async function migrateUsers(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  keyring: Awaited<ReturnType<typeof loadRsaKeyring>>,
  targetVersion: string,
  targetPair: RsaKeyPair,
): Promise<number> {
  let migrated = 0;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("app_documents")
      .select("id,document,revision")
      .eq("collection", "users")
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not read users for RSA rotation: ${error.message}`);
    const page = data ?? [];
    for (const row of page) {
      const document = row.document as Record<string, unknown> & { _id: string };
      const updates = reencryptUserFieldsForKey(document, keyring, targetVersion);
      if (!Object.keys(updates).length) continue;
      const updatedDocument = { ...document, ...updates };
      const { data: updated, error: updateError } = await supabase
        .from("app_documents")
        .update({ document: updatedDocument, revision: Number(row.revision) + 1 })
        .eq("collection", "users")
        .eq("id", row.id)
        .eq("revision", row.revision)
        .select("id")
        .maybeSingle();
      if (updateError) {
        throw new Error(`Could not update user ${document._id} during RSA rotation: ${updateError.message}`);
      }
      if (!updated) {
        throw new Error(`User ${document._id} changed during RSA rotation; rerun after resolving the conflict.`);
      }
      migrated++;
    }
    if (page.length < PAGE_SIZE) break;
  }

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("app_documents")
      .select("id,document")
      .eq("collection", "users")
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not verify users after RSA rotation: ${error.message}`);
    const page = data ?? [];
    for (const row of page) {
      const document = row.document as Record<string, unknown> & { _id: string };
      for (const field of USER_FIELDS) {
        const value = document[field];
        if (typeof value !== "string") continue;
        if (getRsaCiphertextKeyVersion(value) !== targetVersion) {
          throw new Error(`RSA rotation verification found an unmigrated ${field} on user ${document._id}.`);
        }
        decryptVersionedUserValue(value, {
          activeVersion: targetVersion,
          legacyVersion: keyring.legacyVersion,
          keys: new Map([[targetVersion, targetPair]]),
        });
      }
    }
    if (page.length < PAGE_SIZE) break;
  }
  return migrated;
}

async function migrateReviewBodies(
  supabase: ReturnType<typeof createServerSupabaseClient>,
  keyring: Awaited<ReturnType<typeof loadRsaKeyring>>,
  targetVersion: string,
  targetPair: RsaKeyPair,
): Promise<number> {
  let migrated = 0;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("app_documents")
      .select("id,document,revision")
      .eq("collection", "reviews")
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not read reviews for RSA rotation: ${error.message}`);
    const page = data ?? [];
    for (const row of page) {
      const document = row.document as Record<string, unknown> & { _id: string };
      if (typeof document.body !== "string") continue;
      const body = reencryptReviewBodyForKey(document.body, keyring, targetVersion);
      if (body === null) continue;
      const updatedDocument = { ...document, body };
      const { data: updated, error: updateError } = await supabase
        .from("app_documents")
        .update({ document: updatedDocument, revision: Number(row.revision) + 1 })
        .eq("collection", "reviews")
        .eq("id", row.id)
        .eq("revision", row.revision)
        .select("id")
        .maybeSingle();
      if (updateError) {
        throw new Error(`Could not update review ${document._id} during RSA rotation: ${updateError.message}`);
      }
      if (!updated) {
        throw new Error(`Review ${document._id} changed during RSA rotation; rerun after resolving the conflict.`);
      }
      migrated++;
    }
    if (page.length < PAGE_SIZE) break;
  }

  const targetKeyring = {
    activeVersion: targetVersion,
    legacyVersion: keyring.legacyVersion,
    keys: new Map([[targetVersion, targetPair]]),
  };
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("app_documents")
      .select("id,document")
      .eq("collection", "reviews")
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not verify reviews after RSA rotation: ${error.message}`);
    const page = data ?? [];
    for (const row of page) {
      const document = row.document as Record<string, unknown> & { _id: string };
      if (typeof document.body !== "string") continue;
      if (getRsaCiphertextKeyVersion(document.body) !== targetVersion) {
        throw new Error(`RSA rotation verification found an unmigrated review body on ${document._id}.`);
      }
      decryptVersionedText(document.body, targetKeyring);
    }
    if (page.length < PAGE_SIZE) break;
  }
  return migrated;
}

async function assertRotationMigrationsApplied(
  supabase: ReturnType<typeof createServerSupabaseClient>,
): Promise<void> {
  const { error: registryError } = await supabase
    .from("rsa_key_records")
    .select("key_version")
    .limit(1);
  if (registryError) {
    throw new Error(
      `RSA key registry is unavailable. Apply the RSA key-management migrations first: ${registryError.message}`,
    );
  }

  const { error: documentsError } = await supabase
    .from("app_documents")
    .select("id")
    .eq("collection", "users")
    .limit(1);
  if (documentsError) {
    throw new Error(`User document storage is unavailable: ${documentsError.message}`);
  }

  const { error: activationError } = await supabase.rpc("activate_rsa_key_version", {
    target_key_version: "__rotation_schema_check__",
  });
  if (
    activationError &&
    (activationError.code === "PGRST202" ||
      activationError.message.toLowerCase().includes("could not find the function"))
  ) {
    throw new Error(
      "RSA rotation lifecycle migration is missing. Apply supabase/migrations/20270101010000_rsa_rotation_lifecycle.sql first.",
    );
  }
  if (
    activationError &&
    (activationError.code !== "P0001" ||
      !activationError.message.includes("is not prepared for activation"))
  ) {
    throw new Error(`Could not verify RSA rotation lifecycle readiness: ${activationError.message}`);
  }
}

async function main() {
  config({ path: ".env.local", override: true });
  const supabase = createServerSupabaseClient();
  await assertRotationMigrationsApplied(supabase);

  if (!process.argv.includes("--yes")) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new Error("Run rotation from an interactive terminal, or pass --yes after preparing the maintenance window.");
    }
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await prompt.question(
        "Back up the database and .env.local, stop app instances/jobs, and apply both RSA migrations. Type ROTATE to proceed: ",
      );
      if (answer.trim() !== "ROTATE") throw new Error("RSA rotation cancelled.");
    } finally {
      prompt.close();
    }
  }

  const active = await getActiveRsaKeyRecord(supabase);
  if (!active) throw new Error("No active RSA key is registered.");
  const publicRecords = await listPublicRsaKeyRecords(supabase);
  const { version: targetVersion, pair: targetPair } = await prepareTargetKey(supabase, publicRecords);

  if (active.keyVersion === targetVersion) {
    console.log(`${targetVersion} is already active; no rotation is needed.`);
    process.exit(0);
  }

  const keyring = await loadRsaKeyring(supabase);
  const migratedUserCount = await migrateUsers(supabase, keyring, targetVersion, targetPair);
  const migratedReviewCount = await migrateReviewBodies(supabase, keyring, targetVersion, targetPair);
  await activateRsaKeyVersion(supabase, targetVersion);

  console.log(
    `RSA rotation to ${targetVersion} completed and verified (${migratedUserCount} user records and ${migratedReviewCount} review records updated).`,
  );
  console.log("Restart the application so instances load the new active key and keep retired key secrets for decryption.");
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

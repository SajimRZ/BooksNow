import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  decryptRsaText,
  encryptRsaText,
  generateRsaKeyPair,
  getRsaKeyPair,
  type UserEncryptionKeyring,
  type RsaKeyPair,
} from "@/lib/user-encryption";

export type RsaKeyStatus = "active" | "prepared" | "retired" | "revoked";

export type RsaKeyRecord = {
  id: string;
  keyVersion: string;
  status: RsaKeyStatus;
  publicModulus: string;
  publicExponent: string;
  encryptedKeyPayload: string;
  createdAt: string;
  activatedAt: string | null;
  retiredAt: string | null;
  revokedAt: string | null;
};

export type RsaKeyEnvelope = {
  publicModulus: string;
  publicExponent: string;
  privateSecretReference: string;
};

type RsaKeyRow = {
  id: string;
  key_version: string;
  status: RsaKeyStatus;
  public_modulus: string;
  public_exponent: string;
  encrypted_key_payload: string;
  created_at: string;
  activated_at: string | null;
  retired_at: string | null;
  revoked_at: string | null;
};

const KEK_PUBLIC_MODULUS = "RSA_KEK_PUBLIC_MODULUS";
const KEK_PUBLIC_EXPONENT = "RSA_KEK_PUBLIC_EXPONENT";
const KEK_PRIVATE_EXPONENT = "RSA_KEK_PRIVATE_EXPONENT";

export function getRsaKekPair(): RsaKeyPair {
  const modulus = process.env[KEK_PUBLIC_MODULUS];
  const exponent = process.env[KEK_PUBLIC_EXPONENT];
  const privateExponent = process.env[KEK_PRIVATE_EXPONENT];
  if (!modulus || !exponent || !privateExponent) {
    throw new Error(
      "Configure RSA_KEK_PUBLIC_MODULUS, RSA_KEK_PUBLIC_EXPONENT, and RSA_KEK_PRIVATE_EXPONENT in the server environment.",
    );
  }
  return {
    modulus: BigInt(modulus),
    publicExponent: BigInt(exponent),
    privateExponent: BigInt(privateExponent),
  };
}

export function buildEncryptedKeyEnvelope(
  envelope: RsaKeyEnvelope,
  kek = getRsaKekPair(),
): string {
  return encryptRsaText(JSON.stringify(envelope), kek);
}

export function decryptKeyEnvelope(
  encryptedPayload: string,
  kek = getRsaKekPair(),
): RsaKeyEnvelope {
  const parsed = JSON.parse(decryptRsaText(encryptedPayload, kek)) as Partial<RsaKeyEnvelope>;
  if (
    typeof parsed.publicModulus !== "string" ||
    typeof parsed.publicExponent !== "string" ||
    typeof parsed.privateSecretReference !== "string"
  ) {
    throw new Error("The decrypted RSA key envelope is malformed.");
  }
  return parsed as RsaKeyEnvelope;
}

function fromRow(row: RsaKeyRow): RsaKeyRecord {
  return {
    id: row.id,
    keyVersion: row.key_version,
    status: row.status,
    publicModulus: row.public_modulus,
    publicExponent: row.public_exponent,
    encryptedKeyPayload: row.encrypted_key_payload,
    createdAt: row.created_at,
    activatedAt: row.activated_at,
    retiredAt: row.retired_at,
    revokedAt: row.revoked_at,
  };
}

export async function getActiveRsaKeyRecord(
  supabase: SupabaseClient,
): Promise<RsaKeyRecord | null> {
  const { data, error } = await supabase
    .from("rsa_key_records")
    .select("*")
    .eq("status", "active")
    .order("activated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Supabase key lookup failed: ${error.message}`);
  return data ? fromRow(data as RsaKeyRow) : null;
}

export async function loadRsaKeyring(supabase: SupabaseClient): Promise<UserEncryptionKeyring> {
  const { data, error } = await supabase
    .from("rsa_key_records")
    .select("*")
    .neq("status", "revoked")
    .order("created_at", { ascending: true });
  if (error) throw new Error(`Supabase keyring lookup failed: ${error.message}`);
  const records = (data ?? []).map((row) => fromRow(row as RsaKeyRow));
  const active = records.filter((record) => record.status === "active");
  if (active.length !== 1) {
    throw new Error(`Expected exactly one active RSA key; found ${active.length}.`);
  }

  const keys = new Map<string, RsaKeyPair>();
  for (const record of records) {
    const pair = resolveRsaKeyPairFromRecord(record);
    if (pair.modulus.toString() !== record.publicModulus ||
        pair.publicExponent.toString() !== record.publicExponent) {
      throw new Error(`RSA key metadata mismatch for ${record.keyVersion}.`);
    }
    keys.set(record.keyVersion, pair);
  }

  const legacyVersion = process.env.RSA_LEGACY_KEY_VERSION?.trim() || records[0]?.keyVersion;
  if (!legacyVersion || !keys.has(legacyVersion)) {
    throw new Error("The legacy RSA key version is unavailable for untagged ciphertext.");
  }
  return {
    activeVersion: active[0].keyVersion,
    legacyVersion,
    keys,
  };
}

export async function listPublicRsaKeyRecords(
  supabase: SupabaseClient,
): Promise<Array<Pick<RsaKeyRecord, "id" | "keyVersion" | "status" | "publicModulus" | "publicExponent" | "activatedAt" | "retiredAt">>> {
  const { data, error } = await supabase
    .from("rsa_key_records")
    .select("id,key_version,status,public_modulus,public_exponent,activated_at,retired_at")
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Supabase public-key lookup failed: ${error.message}`);
  return (data ?? []).map((row) => ({
    id: String(row.id),
    keyVersion: String(row.key_version),
    status: row.status as RsaKeyStatus,
    publicModulus: String(row.public_modulus),
    publicExponent: String(row.public_exponent),
    activatedAt: row.activated_at ? String(row.activated_at) : null,
    retiredAt: row.retired_at ? String(row.retired_at) : null,
  }));
}

export function resolveRsaKeyPairFromRecord(record: RsaKeyRecord): RsaKeyPair {
  const envelope = decryptKeyEnvelope(record.encryptedKeyPayload);
  if (
    envelope.publicModulus !== record.publicModulus ||
    envelope.publicExponent !== record.publicExponent
  ) {
    throw new Error("The RSA key record and KEK-protected envelope do not match.");
  }
  const privateExponent = process.env[envelope.privateSecretReference];
  if (!privateExponent) {
    throw new Error(
      `Private RSA exponent is unavailable: ${envelope.privateSecretReference} is not configured.`,
    );
  }
  return {
    modulus: BigInt(envelope.publicModulus),
    publicExponent: BigInt(envelope.publicExponent),
    privateExponent: BigInt(privateExponent),
  };
}

export async function registerRsaKeyRecord(
  supabase: SupabaseClient,
  pair: RsaKeyPair,
  options: {
    keyVersion: string;
    privateSecretReference: string;
    status?: RsaKeyStatus;
  },
): Promise<RsaKeyRecord> {
  const envelope: RsaKeyEnvelope = {
    publicModulus: String(pair.modulus),
    publicExponent: String(pair.publicExponent),
    privateSecretReference: options.privateSecretReference,
  };
  const status = options.status ?? "active";
  const now = new Date().toISOString();
  const row = {
    id: options.keyVersion,
    key_version: options.keyVersion,
    status,
    public_modulus: String(pair.modulus),
    public_exponent: String(pair.publicExponent),
    encrypted_key_payload: buildEncryptedKeyEnvelope(envelope),
    activated_at: status === "active" ? now : null,
  };
  const { data, error } = await supabase
    .from("rsa_key_records")
    .upsert(row, { onConflict: "key_version" })
    .select("*")
    .single();
  if (error) throw new Error(`Supabase key registration failed: ${error.message}`);
  return fromRow(data as RsaKeyRow);
}

export async function retireRsaKeyRecord(
  supabase: SupabaseClient,
  keyVersion: string,
): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await supabase
    .from("rsa_key_records")
    .update({ status: "retired", retired_at: now })
    .eq("key_version", keyVersion)
    .eq("status", "active");
  if (error) throw new Error(`Supabase key retirement failed: ${error.message}`);
}

export async function revokeRsaKeyRecord(
  supabase: SupabaseClient,
  keyVersion: string,
): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await supabase
    .from("rsa_key_records")
    .update({ status: "revoked", revoked_at: now })
    .eq("key_version", keyVersion);
  if (error) throw new Error(`Supabase key revocation failed: ${error.message}`);
}

export async function activateRsaKeyVersion(
  supabase: SupabaseClient,
  keyVersion: string,
): Promise<void> {
  const { error } = await supabase.rpc("activate_rsa_key_version", {
    target_key_version: keyVersion,
  });
  if (error) throw new Error(`Supabase RSA key activation failed: ${error.message}`);
}

export async function ensureActiveRsaKeyRecord(supabase: SupabaseClient): Promise<RsaKeyRecord> {
  const existing = await getActiveRsaKeyRecord(supabase);
  if (existing) return existing;

  const pair = getRsaKeyPair();
  const keyVersion = process.env.RSA_ACTIVE_KEY_VERSION?.trim() || "rsa-v1";
  return registerRsaKeyRecord(supabase, pair, {
    keyVersion,
    privateSecretReference: "RSA_PRIVATE_EXPONENT",
  });
}

export async function assertSensitiveRecordEncryptionSchema(supabase: SupabaseClient): Promise<void> {
  const { data, error } = await supabase
    .from("rsa_document_encryption_schema")
    .select("version")
    .eq("version", 3)
    .maybeSingle();
  if (error) {
    throw new Error(`Sensitive record encryption schema lookup failed: ${error.message}`);
  }
  if (!data) {
    throw new Error(
      "Sensitive record encryption migrations are missing. Apply supabase/migrations/20270101020000_sensitive_record_encryption.sql, supabase/migrations/20270101030000_sensitive_record_mirror_encryption.sql, and supabase/migrations/20270101040000_sensitive_record_field_columns.sql before starting BooksNow.",
    );
  }
}

export function createNextRsaKeyPair(): RsaKeyPair {
  return generateRsaKeyPair();
}

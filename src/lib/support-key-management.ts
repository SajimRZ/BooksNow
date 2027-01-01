import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { decryptRsaText, encryptRsaText } from "@/lib/user-encryption";
import { getRsaKekPair } from "@/lib/key-management";
import {
  P256_CURVE,
  P256_ORDER,
  isOnCurve,
  randomScalar,
  scalarMultiply,
  type EllipticPoint,
} from "@/lib/ecc";

export type SupportEccKeyStatus = "active" | "prepared" | "retired" | "revoked";

export type SupportEccKeyRecord = {
  id: string;
  keyVersion: string;
  status: SupportEccKeyStatus;
  curve: "P-256";
  publicKeyX: string;
  publicKeyY: string;
  encryptedKeyPayload: string;
  createdAt: string;
  activatedAt: string | null;
  retiredAt: string | null;
  revokedAt: string | null;
};

export type SupportEccKey = {
  keyVersion: string;
  publicKey: EllipticPoint;
  privateScalar: bigint;
};

export type SupportEccKeyring = {
  activeKeyVersion: string;
  legacyKeyVersion: string;
  keys: ReadonlyMap<string, SupportEccKey>;
};

export type SupportEccKeyPair = {
  privateScalar: bigint;
  publicKey: EllipticPoint;
};

export type SupportEccPublicKey = {
  keyVersion: string;
  algorithm: "EC-ElGamal";
  curve: "P-256";
  x: string;
  y: string;
};

export type SupportEccKeyEnvelope = {
  keyVersion: string;
  curve: "P-256";
  publicKeyX: string;
  publicKeyY: string;
  privateSecretReference: string;
};

type SupportEccKeyRow = {
  id: string;
  key_version: string;
  status: SupportEccKeyStatus;
  curve: string;
  public_key_x: string;
  public_key_y: string;
  encrypted_key_payload: string;
  created_at: string;
  activated_at: string | null;
  retired_at: string | null;
  revoked_at: string | null;
};

type DerElement = { tag: number; value: Uint8Array; end: number };

const TABLE = "support_ecc_key_records";
const LEGACY_KEY_VERSION = "support-ecc-v1";
const SUPPORT_KEY_VERSION_PATTERN = /^support-ecc-v\d+$/;
const PRIVATE_REFERENCE_PATTERN = /^SUPPORT_ECC_(?:PRIVATE_KEY_B64|V\d+_PRIVATE_KEY_B64)$/;

export class SupportEccKeyConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SupportEccKeyConfigurationError";
  }
}

function readDerElement(bytes: Uint8Array, offset: number): DerElement {
  if (offset + 2 > bytes.length) throw new Error("Malformed support ECC key encoding.");
  const tag = bytes[offset];
  let length = bytes[offset + 1];
  let valueStart = offset + 2;
  if (length & 0x80) {
    const lengthBytes = length & 0x7f;
    if (lengthBytes === 0 || lengthBytes > 4 || valueStart + lengthBytes > bytes.length) {
      throw new Error("Malformed support ECC key length.");
    }
    length = 0;
    for (let index = 0; index < lengthBytes; index++) {
      length = length * 256 + bytes[valueStart + index];
    }
    valueStart += lengthBytes;
  }
  const end = valueStart + length;
  if (end > bytes.length) throw new Error("Truncated support ECC key.");
  return { tag, value: bytes.subarray(valueStart, end), end };
}

function derChildren(sequence: Uint8Array): DerElement[] {
  const children: DerElement[] = [];
  let offset = 0;
  while (offset < sequence.length) {
    const child = readDerElement(sequence, offset);
    children.push(child);
    offset = child.end;
  }
  return children;
}

function bytesToBigInt(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

export function supportPrivateScalarFromBytes(encoded: Uint8Array): bigint {
  if (encoded.length === 32) return bytesToBigInt(encoded);

  const pkcs8 = readDerElement(encoded, 0);
  if (pkcs8.tag !== 0x30 || pkcs8.end !== encoded.length) {
    throw new Error("A support ECC key must contain a 32-byte scalar or a P-256 PKCS#8 key.");
  }
  const privateKeyOctets = derChildren(pkcs8.value).find((element) => element.tag === 0x04);
  if (!privateKeyOctets) throw new Error("P-256 private scalar is missing from the support key.");
  const ecPrivateKey = readDerElement(privateKeyOctets.value, 0);
  if (ecPrivateKey.tag !== 0x30 || ecPrivateKey.end !== privateKeyOctets.value.length) {
    throw new Error("Malformed P-256 private key.");
  }
  const scalarOctets = derChildren(ecPrivateKey.value).find(
    (element) => element.tag === 0x04 && element.value.length === 32,
  );
  if (!scalarOctets) throw new Error("P-256 private scalar is missing from the support key.");
  return bytesToBigInt(scalarOctets.value);
}

function privateScalarFromReference(reference: string): bigint {
  if (!PRIVATE_REFERENCE_PATTERN.test(reference)) {
    throw new Error("The support ECC private-key reference is invalid.");
  }
  const encoded = process.env[reference];
  if (!encoded) {
    throw new SupportEccKeyConfigurationError(
      `${reference} is required to decrypt support messages. Restore the server-side private key or its backup.`,
    );
  }
  const scalar = supportPrivateScalarFromBytes(Buffer.from(encoded, "base64"));
  if (scalar <= 0n || scalar >= P256_ORDER) {
    throw new Error(`The support ECC private scalar in ${reference} is out of range.`);
  }
  return scalar;
}

export function createSupportEccKeyPair(privateScalar = randomScalar(P256_ORDER)): SupportEccKeyPair {
  if (privateScalar <= 0n || privateScalar >= P256_ORDER) {
    throw new RangeError("The support ECC private scalar is out of range.");
  }
  const publicKey = scalarMultiply(P256_CURVE, privateScalar);
  if (!publicKey) throw new Error("The support ECC private scalar produced an invalid public key.");
  return { privateScalar, publicKey };
}

export function buildEncryptedSupportEccKeyEnvelope(envelope: SupportEccKeyEnvelope): string {
  return encryptRsaText(JSON.stringify(envelope), getRsaKekPair());
}

export function decryptSupportEccKeyEnvelope(ciphertext: string): SupportEccKeyEnvelope {
  const parsed: unknown = JSON.parse(decryptRsaText(ciphertext, getRsaKekPair()));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("The decrypted support ECC key envelope is malformed.");
  }
  const value = parsed as Partial<SupportEccKeyEnvelope>;
  if (
    typeof value.keyVersion !== "string" ||
    !SUPPORT_KEY_VERSION_PATTERN.test(value.keyVersion) ||
    value.curve !== "P-256" ||
    typeof value.publicKeyX !== "string" ||
    !/^\d+$/.test(value.publicKeyX) ||
    typeof value.publicKeyY !== "string" ||
    !/^\d+$/.test(value.publicKeyY) ||
    typeof value.privateSecretReference !== "string" ||
    !PRIVATE_REFERENCE_PATTERN.test(value.privateSecretReference)
  ) {
    throw new Error("The decrypted support ECC key envelope is malformed.");
  }
  return value as SupportEccKeyEnvelope;
}

function fromRow(row: SupportEccKeyRow): SupportEccKeyRecord {
  if (!["active", "prepared", "retired", "revoked"].includes(row.status)) {
    throw new Error(`Unknown support ECC key status: ${row.status}.`);
  }
  if (row.curve !== "P-256") throw new Error(`Unsupported support ECC curve: ${row.curve}.`);
  return {
    id: String(row.id),
    keyVersion: String(row.key_version),
    status: row.status,
    curve: "P-256",
    publicKeyX: String(row.public_key_x),
    publicKeyY: String(row.public_key_y),
    encryptedKeyPayload: String(row.encrypted_key_payload),
    createdAt: String(row.created_at),
    activatedAt: row.activated_at ? String(row.activated_at) : null,
    retiredAt: row.retired_at ? String(row.retired_at) : null,
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
  };
}

export async function assertSupportEccKeyManagementSchema(supabase: SupabaseClient): Promise<void> {
  const { error } = await supabase.from(TABLE).select("key_version").limit(1);
  if (error) {
    throw new Error(
      `Support ECC key-management migration is missing or unavailable. Apply supabase/migrations/20270101070000_support_ecc_key_management.sql: ${error.message}`,
    );
  }
}

export async function listSupportEccKeyRecords(
  supabase: SupabaseClient,
): Promise<SupportEccKeyRecord[]> {
  const { data, error } = await supabase.from(TABLE).select("*").order("created_at", { ascending: true });
  if (error) throw new Error(`Support ECC key registry lookup failed: ${error.message}`);
  return (data ?? []).map((row) => fromRow(row as SupportEccKeyRow));
}

export async function getActiveSupportEccKeyRecord(
  supabase: SupabaseClient,
): Promise<SupportEccKeyRecord | null> {
  const { data, error } = await supabase
    .from(TABLE)
    .select("*")
    .eq("status", "active")
    .maybeSingle();
  if (error) throw new Error(`Support ECC active-key lookup failed: ${error.message}`);
  return data ? fromRow(data as SupportEccKeyRow) : null;
}

export async function registerSupportEccKeyRecord(
  supabase: SupabaseClient,
  pair: SupportEccKeyPair,
  options: {
    keyVersion: string;
    privateSecretReference: string;
    status?: Exclude<SupportEccKeyStatus, "revoked">;
  },
): Promise<SupportEccKeyRecord> {
  if (!SUPPORT_KEY_VERSION_PATTERN.test(options.keyVersion)) {
    throw new Error(`Invalid support ECC key version: ${options.keyVersion}.`);
  }
  if (!PRIVATE_REFERENCE_PATTERN.test(options.privateSecretReference)) {
    throw new Error("The support ECC private-key reference is invalid.");
  }
  if (!pair.publicKey || !isOnCurve(P256_CURVE, pair.publicKey)) {
    throw new Error("Cannot register an invalid P-256 public key.");
  }
  const derivedPublicKey = scalarMultiply(P256_CURVE, pair.privateScalar);
  if (
    !derivedPublicKey ||
    derivedPublicKey.x !== pair.publicKey.x ||
    derivedPublicKey.y !== pair.publicKey.y
  ) {
    throw new Error("The support ECC public key does not match its private scalar.");
  }

  const status = options.status ?? "active";
  const now = new Date().toISOString();
  const envelope: SupportEccKeyEnvelope = {
    keyVersion: options.keyVersion,
    curve: "P-256",
    publicKeyX: String(pair.publicKey.x),
    publicKeyY: String(pair.publicKey.y),
    privateSecretReference: options.privateSecretReference,
  };
  const row = {
    id: options.keyVersion,
    key_version: options.keyVersion,
    status,
    curve: "P-256",
    public_key_x: envelope.publicKeyX,
    public_key_y: envelope.publicKeyY,
    encrypted_key_payload: buildEncryptedSupportEccKeyEnvelope(envelope),
    activated_at: status === "active" ? now : null,
  };
  const { data, error } = await supabase
    .from(TABLE)
    .upsert(row, { onConflict: "key_version" })
    .select("*")
    .single();
  if (error) throw new Error(`Support ECC key registration failed: ${error.message}`);
  return fromRow(data as SupportEccKeyRow);
}

export function resolveSupportEccKeyRecord(record: SupportEccKeyRecord): SupportEccKey {
  const envelope = decryptSupportEccKeyEnvelope(record.encryptedKeyPayload);
  if (
    envelope.keyVersion !== record.keyVersion ||
    envelope.curve !== record.curve ||
    envelope.publicKeyX !== record.publicKeyX ||
    envelope.publicKeyY !== record.publicKeyY
  ) {
    throw new Error("The support ECC key record and KEK-protected envelope do not match.");
  }
  const privateScalar = privateScalarFromReference(envelope.privateSecretReference);
  const publicKey = scalarMultiply(P256_CURVE, privateScalar);
  if (
    !publicKey ||
    String(publicKey.x) !== record.publicKeyX ||
    String(publicKey.y) !== record.publicKeyY ||
    !isOnCurve(P256_CURVE, publicKey)
  ) {
    throw new Error(`The support ECC private key does not match public key ${record.keyVersion}.`);
  }
  return { keyVersion: record.keyVersion, publicKey, privateScalar };
}

export async function ensureActiveSupportEccKeyRecord(
  supabase: SupabaseClient,
): Promise<SupportEccKeyRecord> {
  const active = await getActiveSupportEccKeyRecord(supabase);
  if (active) return active;

  const records = await listSupportEccKeyRecords(supabase);
  if (records.length) {
    throw new Error("No active support ECC key exists. Activate a prepared key before using the support inbox.");
  }
  const privateScalar = privateScalarFromReference("SUPPORT_ECC_PRIVATE_KEY_B64");
  return registerSupportEccKeyRecord(
    supabase,
    createSupportEccKeyPair(privateScalar),
    {
      keyVersion: LEGACY_KEY_VERSION,
      privateSecretReference: "SUPPORT_ECC_PRIVATE_KEY_B64",
      status: "active",
    },
  );
}

export async function loadSupportEccKeyring(supabase: SupabaseClient): Promise<SupportEccKeyring> {
  const records = (await listSupportEccKeyRecords(supabase)).filter(
    (record) => record.status === "active" || record.status === "retired",
  );
  const active = records.filter((record) => record.status === "active");
  if (active.length !== 1) {
    throw new Error(`Expected exactly one active support ECC key; found ${active.length}.`);
  }

  const keys = new Map(records.map((record) => [record.keyVersion, resolveSupportEccKeyRecord(record)]));
  const legacyKeyVersion = process.env.SUPPORT_ECC_LEGACY_KEY_VERSION?.trim() || LEGACY_KEY_VERSION;
  if (!keys.has(legacyKeyVersion)) {
    throw new SupportEccKeyConfigurationError(
      `Support ECC legacy key ${legacyKeyVersion} is unavailable. Keep its private key configured to read existing version-two messages.`,
    );
  }
  return { activeKeyVersion: active[0].keyVersion, legacyKeyVersion, keys };
}

export async function activateSupportEccKeyVersion(
  supabase: SupabaseClient,
  keyVersion: string,
): Promise<void> {
  const { error } = await supabase.rpc("activate_support_ecc_key_version", {
    target_key_version: keyVersion,
  });
  if (error) throw new Error(`Support ECC key activation failed: ${error.message}`);
}

export async function revokeSupportEccKeyRecord(
  supabase: SupabaseClient,
  keyVersion: string,
): Promise<void> {
  const active = await getActiveSupportEccKeyRecord(supabase);
  if (active?.keyVersion === keyVersion) {
    throw new Error("Activate a replacement support ECC key before revoking the active key.");
  }
  const { error } = await supabase
    .from(TABLE)
    .update({ status: "revoked", revoked_at: new Date().toISOString() })
    .eq("key_version", keyVersion)
    .in("status", ["prepared", "retired"]);
  if (error) throw new Error(`Support ECC key revocation failed: ${error.message}`);
}

export async function getSupportEccKeyring(): Promise<SupportEccKeyring> {
  const supabase = createServerSupabaseClient();
  await assertSupportEccKeyManagementSchema(supabase);
  await ensureActiveSupportEccKeyRecord(supabase);
  return loadSupportEccKeyring(supabase);
}

export async function getActiveSupportEccPublicKey(): Promise<SupportEccPublicKey> {
  const supabase = createServerSupabaseClient();
  await assertSupportEccKeyManagementSchema(supabase);
  const record = await getActiveSupportEccKeyRecord(supabase);
  if (!record) throw new Error("No active support ECC key is registered.");
  const active = resolveSupportEccKeyRecord(record);
  if (!active.publicKey) throw new Error("The active support ECC public key is unavailable.");
  return {
    keyVersion: active.keyVersion,
    algorithm: "EC-ElGamal",
    curve: "P-256",
    x: String(active.publicKey.x),
    y: String(active.publicKey.y),
  };
}

export function generateSupportEccKeyPair(): SupportEccKeyPair {
  return createSupportEccKeyPair();
}

export function encodeSupportEccPrivateKey(privateScalar: bigint): string {
  if (privateScalar <= 0n || privateScalar >= P256_ORDER) {
    throw new RangeError("The support ECC private scalar is out of range.");
  }
  const hex = privateScalar.toString(16).padStart(64, "0");
  return Buffer.from(hex, "hex").toString("base64");
}

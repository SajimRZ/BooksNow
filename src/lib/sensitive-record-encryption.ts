import {
  decryptVersionedText,
  decryptVersionedUserValue,
  encryptVersionedText,
  getRsaCiphertextKeyVersion,
  reencryptVersionedTextForKey,
  reencryptUserFieldsForKey,
  type UserEncryptionKeyring,
} from "@/lib/user-encryption";

export const RSA_PROTECTED_COLLECTIONS = [
  "users",
  "memberships",
  "loans",
  "holds",
  "fines",
  "notifications",
  "reviews",
  "activity",
] as const;

export type RsaProtectedCollection = (typeof RSA_PROTECTED_COLLECTIONS)[number];
export type RsaProtectedDocument = Record<string, unknown> & { _id: string };

type LookupFieldMap = Partial<Record<RsaProtectedCollection, readonly string[]>>;
type ProtectedDocumentEnvelope = {
  payload: string;
  lookup: Record<string, string>;
  fields?: Record<string, string | null>;
};
type EncryptedSensitiveDocument = RsaProtectedDocument & {
  _rsaProtected: ProtectedDocumentEnvelope;
};

const LOOKUP_FIELDS: LookupFieldMap = {
  users: ["email"],
  memberships: ["libraryId", "userId"],
  loans: ["copyId", "userId"],
  holds: ["bookId", "status"],
  notifications: ["dedupeKey"],
  reviews: ["bookId", "userId"],
  activity: ["libraryId", "createdAt"],
};

const FIELD_NAMES: Record<RsaProtectedCollection, readonly string[]> = {
  users: [
    "email",
    "name",
    "image",
    "passwordHash",
    "totpSecret",
    "totpEnabled",
    "isDemo",
    "lastSeenAt",
    "createdAt",
  ],
  memberships: ["libraryId", "userId", "role", "createdAt"],
  loans: [
    "libraryId",
    "bookId",
    "copyId",
    "userId",
    "issuedById",
    "borrowedAt",
    "dueAt",
    "returnedAt",
    "renewals",
  ],
  holds: ["libraryId", "bookId", "userId", "status", "readyAt", "expiresAt", "createdAt"],
  fines: [
    "libraryId",
    "userId",
    "loanId",
    "amountCents",
    "reason",
    "status",
    "note",
    "resolvedAt",
    "resolvedById",
    "createdAt",
  ],
  notifications: [
    "userId",
    "libraryId",
    "kind",
    "title",
    "body",
    "href",
    "dedupeKey",
    "i18n",
    "readAt",
    "emailedAt",
    "createdAt",
  ],
  reviews: ["bookId", "userId", "rating", "body", "createdAt"],
  activity: [
    "libraryId",
    "actorId",
    "action",
    "bookId",
    "subjectUserId",
    "message",
    "i18n",
    "createdAt",
  ],
};

function isProtectedCollection(collection: string): collection is RsaProtectedCollection {
  return (RSA_PROTECTED_COLLECTIONS as readonly string[]).includes(collection);
}

function isEnvelope(value: unknown): value is ProtectedDocumentEnvelope {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const envelope = value as Partial<ProtectedDocumentEnvelope>;
  return (
    typeof envelope.payload === "string" &&
    Boolean(envelope.lookup) &&
    typeof envelope.lookup === "object" &&
    !Array.isArray(envelope.lookup)
  );
}

function serializeLookupValue(value: unknown): string {
  if (value === undefined) return "undefined";
  const normalized = value instanceof Date ? value.toISOString() : value;
  const serialized = JSON.stringify(normalized);
  if (serialized === undefined) throw new Error("Could not serialize a protected document lookup value.");
  return serialized;
}

function serializeFieldValue(value: unknown): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("Could not serialize a protected document field.");
  return serialized;
}

function buildFieldProjection(
  collection: RsaProtectedCollection,
  document: RsaProtectedDocument,
  keyring: UserEncryptionKeyring,
): Record<string, string | null> {
  const fields: Record<string, string | null> = {};
  for (const field of FIELD_NAMES[collection]) {
    const value = document[field];
    fields[field] = value == null ? null : encryptVersionedText(serializeFieldValue(value), keyring);
  }
  return fields;
}

function getLookupPlaintext(
  collection: RsaProtectedCollection,
  field: string,
  value: unknown,
  keyring: UserEncryptionKeyring,
): unknown {
  if (collection === "users" && field === "email" && typeof value === "string") {
    return decryptVersionedUserValue(value, keyring).toLowerCase();
  }
  return value;
}

function buildLookup(
  collection: RsaProtectedCollection,
  document: RsaProtectedDocument,
  keyring: UserEncryptionKeyring,
): Record<string, string> {
  const lookup: Record<string, string> = {};
  for (const field of LOOKUP_FIELDS[collection] ?? []) {
    const value = getLookupPlaintext(collection, field, document[field], keyring);
    lookup[field] = encryptVersionedText(serializeLookupValue(value), keyring);
  }
  if (collection === "loans") lookup.isOpen = document.returnedAt == null ? "true" : "false";
  return lookup;
}

export function isRsaProtectedDocument(value: unknown): value is EncryptedSensitiveDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const document = value as Record<string, unknown>;
  return typeof document._id === "string" && isEnvelope(document._rsaProtected);
}

export function hasEncryptedSensitiveFieldProjection(
  collection: string,
  document: RsaProtectedDocument,
  plaintextDocument: RsaProtectedDocument,
  keyring: UserEncryptionKeyring,
): boolean {
  if (!isProtectedCollection(collection) || !isRsaProtectedDocument(document)) return false;
  const envelope = document._rsaProtected as ProtectedDocumentEnvelope;
  const fields = envelope.fields;
  if (!fields || Object.keys(fields).length !== FIELD_NAMES[collection].length) return false;

  for (const field of FIELD_NAMES[collection]) {
    const value = plaintextDocument[field];
    const ciphertext = fields[field];
    if (value == null) {
      if (ciphertext !== null) return false;
      continue;
    }
    if (typeof ciphertext !== "string") return false;
    if (decryptVersionedText(ciphertext, keyring) !== serializeFieldValue(value)) return false;
  }
  return true;
}

export function encryptSensitiveDocument(
  collection: string,
  document: RsaProtectedDocument,
  keyring: UserEncryptionKeyring,
): RsaProtectedDocument {
  if (!isProtectedCollection(collection)) return document;
  const serialized = JSON.stringify(document);
  if (serialized === undefined) throw new Error(`Could not serialize a ${collection} document for RSA encryption.`);
  const protectedDocument = {
    _id: document._id,
    _rsaProtected: {
      payload: encryptVersionedText(serialized, keyring),
      lookup: buildLookup(collection, document, keyring),
      fields: buildFieldProjection(collection, document, keyring),
    },
  };
  return protectedDocument;
}

export function decryptSensitiveDocument<T extends RsaProtectedDocument>(
  collection: string,
  document: T,
  keyring: UserEncryptionKeyring,
): T {
  if (!isProtectedCollection(collection) || !isRsaProtectedDocument(document)) return document;
  const envelope = document._rsaProtected as ProtectedDocumentEnvelope;
  const decrypted: unknown = JSON.parse(decryptVersionedText(envelope.payload, keyring));
  if (!decrypted || typeof decrypted !== "object" || Array.isArray(decrypted)) {
    throw new Error(`Decrypted ${collection} document is not a JSON object.`);
  }
  const result = decrypted as Record<string, unknown>;
  if (result._id !== document._id) {
    throw new Error(`Decrypted ${collection} document ID does not match its database row.`);
  }
  return result as T;
}

export function reencryptSensitiveDocumentForKey(
  collection: string,
  document: RsaProtectedDocument,
  keyring: UserEncryptionKeyring,
  targetVersion: string,
): RsaProtectedDocument | null {
  if (!isProtectedCollection(collection)) return null;
  const plaintextDocument = decryptSensitiveDocument(collection, document, keyring);
  const updatedDocument: RsaProtectedDocument = { ...plaintextDocument };
  let innerDataChanged = false;

  if (collection === "users") {
    const updates = reencryptUserFieldsForKey(plaintextDocument, keyring, targetVersion);
    Object.assign(updatedDocument, updates);
    innerDataChanged = Object.keys(updates).length > 0;
  } else if (collection === "reviews" && typeof plaintextDocument.body === "string") {
    const body = reencryptVersionedTextForKey(plaintextDocument.body, keyring, targetVersion);
    if (body !== null) {
      updatedDocument.body = body;
      innerDataChanged = true;
    }
  }

  const currentVersion = isRsaProtectedDocument(document)
    ? getRsaCiphertextKeyVersion((document._rsaProtected as ProtectedDocumentEnvelope).payload)
    : null;
  const existingFields = isRsaProtectedDocument(document)
    ? (document._rsaProtected as ProtectedDocumentEnvelope).fields
    : undefined;
  const fieldsAreCurrent =
    hasEncryptedSensitiveFieldProjection(collection, document, plaintextDocument, keyring) &&
    Object.values(existingFields ?? {}).every(
      (value) => value === null || (typeof value === "string" && getRsaCiphertextKeyVersion(value) === targetVersion),
    );
  if (
    currentVersion === targetVersion &&
    !innerDataChanged &&
    fieldsAreCurrent
  ) {
    return null;
  }
  return encryptSensitiveDocument(collection, updatedDocument, {
    ...keyring,
    activeVersion: targetVersion,
  });
}

export function verifySensitiveDocumentVersion(
  collection: string,
  document: RsaProtectedDocument,
  keyring: UserEncryptionKeyring,
  targetVersion: string,
): void {
  if (!isProtectedCollection(collection)) {
    throw new Error(`RSA rotation verification received an unprotected collection: ${collection}.`);
  }
  if (!isRsaProtectedDocument(document)) {
    throw new Error(`RSA rotation verification found a plaintext ${collection} document ${document._id}.`);
  }
  const envelope = document._rsaProtected as ProtectedDocumentEnvelope;
  if (getRsaCiphertextKeyVersion(envelope.payload) !== targetVersion) {
    throw new Error(`RSA rotation verification found an unmigrated ${collection} document ${document._id}.`);
  }
  const targetKeyring = { ...keyring, activeVersion: targetVersion };
  const plaintext = decryptSensitiveDocument(collection, document, targetKeyring);
  const expectedLookup = buildLookup(collection, plaintext, targetKeyring);
  if (
    Object.keys(expectedLookup).length !== Object.keys(envelope.lookup).length ||
    Object.entries(expectedLookup).some(([field, value]) => envelope.lookup[field] !== value)
  ) {
    throw new Error(`RSA rotation verification found an invalid lookup index on ${collection} document ${document._id}.`);
  }
  if (!hasEncryptedSensitiveFieldProjection(collection, document, plaintext, targetKeyring)) {
    throw new Error(`RSA rotation verification found invalid field ciphertexts on ${collection} document ${document._id}.`);
  }
  for (const value of Object.values(envelope.fields ?? {})) {
    if (typeof value === "string" && getRsaCiphertextKeyVersion(value) !== targetVersion) {
      throw new Error(`RSA rotation verification found an unmigrated field on ${collection} document ${document._id}.`);
    }
  }
  if (collection === "users") {
    for (const field of ["email", "name", "image", "totpSecret"]) {
      const value = plaintext[field];
      if (typeof value === "string" && getRsaCiphertextKeyVersion(value) !== targetVersion) {
        throw new Error(`RSA rotation verification found an unmigrated user ${field} on ${document._id}.`);
      }
    }
  }
  if (
    collection === "reviews" &&
    typeof plaintext.body === "string" &&
    getRsaCiphertextKeyVersion(plaintext.body) !== targetVersion
  ) {
    throw new Error(`RSA rotation verification found an unmigrated review body on ${document._id}.`);
  }
}

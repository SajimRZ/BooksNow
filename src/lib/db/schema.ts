import type { StoredText } from "../../i18n/stored";

export const ROLE_VALUES = ["admin", "librarian", "member"] as const;
export const HOLD_STATUS_VALUES = [
  "waiting", // in the queue
  "ready", // a copy is reserved for this member
  "fulfilled", // member borrowed the reserved copy
  "cancelled",
  "expired",
] as const;
export const COPY_CONDITION_VALUES = ["new", "good", "fair", "poor", "damaged"] as const;
export const COPY_STATUS_VALUES = [
  "active", // on the shelf or on loan
  "lost",
  "withdrawn", // removed from circulation (worn out, donated, ...)
] as const;
export const FINE_REASON_VALUES = ["overdue", "lost", "damaged"] as const;
export const FINE_STATUS_VALUES = ["open", "paid", "waived"] as const;
export const NOTIFICATION_KIND_VALUES = ["due_soon", "overdue", "hold_ready", "fine"] as const;

export type Role = (typeof ROLE_VALUES)[number];
export type HoldStatus = (typeof HOLD_STATUS_VALUES)[number];
export type CopyCondition = (typeof COPY_CONDITION_VALUES)[number];
export type CopyStatus = (typeof COPY_STATUS_VALUES)[number];
export type FineReason = (typeof FINE_REASON_VALUES)[number];
export type FineStatus = (typeof FINE_STATUS_VALUES)[number];
export type NotificationKind = (typeof NOTIFICATION_KIND_VALUES)[number];

/**
 * A library (tenant). Every catalogue, loan, hold, fine and log entry belongs to one,
 * and each library sets its own circulation rules.
 */
export type Library = {
  id: string;
  name: string;
  slug: string;
  /** Short code used as the barcode prefix, e.g. "CEN" -> CEN-00042. */
  code: string;
  tagline: string | null;
  loanDays: number;
  maxLoans: number;
  maxRenewals: number;
  holdPickupDays: number;
  /** Fines are stored in cents to avoid floating-point money. 0 turns fines off. */
  finePerDayCents: number;
  fineGraceDays: number;
  maxFineCents: number;
  lostItemFeeCents: number;
  /** Members can't borrow while they owe at least this much. 0 = never block. */
  blockAtCents: number;
  currency: string;
  createdAt: Date;
};

export const LIBRARY_DEFAULTS = {
  tagline: null as string | null,
  loanDays: 14,
  maxLoans: 5,
  maxRenewals: 2,
  holdPickupDays: 3,
  finePerDayCents: 25,
  fineGraceDays: 0,
  maxFineCents: 1000,
  lostItemFeeCents: 2000,
  blockAtCents: 500,
  currency: "USD",
};

export type User = {
  id: string;
  /** Plaintext in application code; the users collection adapter encrypts it at rest. */
  email: string;
  /** Plaintext in application code; the users collection adapter encrypts it at rest. */
  name: string | null;
  /** Plaintext in application code; the users collection adapter encrypts it at rest. */
  image: string | null;
  /** Salted SHA-256 password hash (`<saltHex>:<iterations>:<hashHex>`). Null for passwordless/Google accounts. */
  passwordHash: string | null;
  /** Plaintext Base32 TOTP secret in app code; encrypted at rest by the users collection adapter. */
  totpSecret?: string | null;
  /** When true, sign-in requires a valid second-factor TOTP code before access is granted. */
  totpEnabled?: boolean;
  isDemo: boolean;
  lastSeenAt: Date | null;
  createdAt: Date;
};

/** A person's role in one library. The same account can be a librarian here and a member there. */
export type Membership = {
  id: string;
  libraryId: string;
  userId: string;
  role: Role;
  createdAt: Date;
};

export type Book = {
  id: string;
  libraryId: string;
  title: string;
  author: string;
  isbn: string | null;
  genre: string | null;
  tags: string[];
  publishedYear: number | null;
  publisher: string | null;
  pages: number | null;
  language: string;
  description: string | null;
  coverUrl: string | null;
  /** Shelf / call number for the title. */
  location: string | null;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type NewBook = Partial<Pick<Book, "id" | "isbn" | "genre" | "tags" | "publishedYear" | "publisher" | "pages" | "language" | "description" | "coverUrl" | "location" | "createdById" | "createdAt" | "updatedAt">> &
  Pick<Book, "libraryId" | "title" | "author">;

/** A physical item. Loans are made against a specific copy, identified by its barcode. */
export type Copy = {
  id: string;
  bookId: string;
  barcode: string;
  condition: CopyCondition;
  status: CopyStatus;
  note: string | null;
  acquiredAt: Date;
  createdAt: Date;
};

export type Loan = {
  id: string;
  libraryId: string;
  bookId: string;
  copyId: string;
  userId: string;
  issuedById: string | null;
  borrowedAt: Date;
  dueAt: Date;
  returnedAt: Date | null;
  renewals: number;
};

export type Hold = {
  id: string;
  libraryId: string;
  bookId: string;
  userId: string;
  status: HoldStatus;
  readyAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
};

export type Fine = {
  id: string;
  libraryId: string;
  userId: string;
  loanId: string | null;
  amountCents: number;
  reason: FineReason;
  status: FineStatus;
  note: string | null;
  resolvedAt: Date | null;
  resolvedById: string | null;
  createdAt: Date;
};

export type Notification = {
  id: string;
  userId: string;
  libraryId: string;
  kind: NotificationKind;
  title: string;
  body: string;
  href: string | null;
  /** Stops the daily job from sending the same reminder twice. */
  dedupeKey: string;
  /** Title and body as message keys, so each reader sees them in their language. */
  i18n: { title: StoredText; body: StoredText } | null;
  readAt: Date | null;
  emailedAt: Date | null;
  createdAt: Date;
};

export type Review = {
  id: string;
  bookId: string;
  userId: string;
  rating: number;
  body: string | null;
  createdAt: Date;
};

export type SupportIssue = {
  id: string;
  libraryId: string;
  userId: string;
  status: "open" | "resolved";
  createdAt: Date;
  updatedAt: Date;
  resolvedAt: Date | null;
};

export type EncryptedSupportMessageV1 = {
  version: 1;
  ephemeralPublicKey: string;
  salt: string;
  iv: string;
  ciphertext: string;
  authTag: string;
  mac: string;
};

export type EncryptedSupportMessageV2 = {
  version: 2;
  plaintextLength: number;
  ciphertext: string;
  mac: string;
};

export type EncryptedSupportMessageV3 = {
  version: 3;
  keyVersion: string;
  plaintextLength: number;
  ciphertext: string;
  mac: string;
};

export type EncryptedSupportMessage =
  | EncryptedSupportMessageV1
  | EncryptedSupportMessageV2
  | EncryptedSupportMessageV3;

export type SupportMessage = {
  id: string;
  libraryId: string;
  issueId: string;
  senderId: string;
  senderRole: Role;
  envelope: EncryptedSupportMessage;
  createdAt: Date;
};

export type Activity = {
  id: string;
  libraryId: string;
  actorId: string | null;
  action: string;
  bookId: string | null;
  subjectUserId: string | null;
  message: string;
  /** The message as a key + parameters, rendered in the reader's language. */
  i18n: StoredText | null;
  createdAt: Date;
};

/** Persisted document shape: uses UUID string `_id` instead of app-facing `id`. */
export type StoredDoc<T extends { id: string }> = Omit<T, "id"> & { _id: string };

/** Converts a stored document (`_id`) into an app object (`id`). */
export type WithAppId<D> = D extends { _id: infer I } ? Omit<D, "_id"> & { id: I } : D;

export function fromDoc<D extends { _id: string }>(doc: D): WithAppId<D>;
export function fromDoc<D extends { _id: string }>(doc: D | null | undefined): WithAppId<D> | null;
export function fromDoc<D extends { _id: string }>(doc: D | null | undefined): WithAppId<D> | null {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return { id: _id, ...rest } as WithAppId<D>;
}

export function fromDocs<D extends { _id: string }>(docs: D[]): WithAppId<D>[] {
  return docs.map((d) => fromDoc(d));
}

export function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "23505";
}

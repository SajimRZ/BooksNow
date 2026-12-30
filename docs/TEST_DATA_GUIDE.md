# BooksNow Test Data Guide

This guide documents what each Supabase table needs so you can manually repopulate test data after clearing user-related rows.

> **Kept intact:** `libraries`, `books`, and `copies` (with `books.created_by_id` set to `null`).
> **Cleared:** `users`, `memberships`, `loans`, `holds`, `fines`, `notifications`, `reviews`, and `activity`.
>
> **Important:** The app currently reads and writes through `public.app_documents`, and the database trigger `app_documents_sync_trg` mirrors every change into the typed relational tables below. Insert/update via the app UI or into `public.app_documents` (matching the JSON keys shown below) so both stay in sync.

---

## 1. `libraries` (kept — 2 rows)
Pre-existing tenants used as the library boundary for everything else.

| Relational column | JSON key (`app_documents`) | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | `_id` | `text` (UUID) | Yes | Primary key |
| `name` | `name` | `text` | Yes | e.g. `BooksNow Central Library` |
| `slug` | `slug` | `text` | Yes | Unique, e.g. `central` |
| `code` | `code` | `text` | Yes | Unique barcode prefix, e.g. `CEN` |
| `tagline` | `tagline` | `text` | No | Nullable |
| `loan_days` | `loanDays` | `integer` | Yes | Default `14` |
| `max_loans` | `maxLoans` | `integer` | Yes | Default `5` |
| `max_renewals` | `maxRenewals` | `integer` | Yes | Default `2` |
| `hold_pickup_days` | `holdPickupDays` | `integer` | Yes | Default `3` |
| `fine_per_day_cents` | `finePerDayCents` | `integer` | Yes | Default `25` |
| `fine_grace_days` | `fineGraceDays` | `integer` | Yes | Default `0` |
| `max_fine_cents` | `maxFineCents` | `integer` | Yes | Default `1000` |
| `lost_item_fee_cents` | `lostItemFeeCents` | `integer` | Yes | Default `2000` |
| `block_at_cents` | `blockAtCents` | `integer` | Yes | Default `500` |
| `currency` | `currency` | `text` | Yes | Default `USD` |
| `created_at` | `createdAt` | `timestamptz` | Yes | ISO timestamp |

---

## 2. `users` (cleared)
Recommended: create test users through **`/signup`** (or Google Sign-In) so `email`, `name`, `image`, and `totpSecret` are automatically RSA-encrypted and `passwordHash` is properly hashed and salted with SHA-256.

| Relational column | JSON key (`app_documents`) | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | `_id` | `text` (UUID) | Yes | Primary key |
| `email` | `email` | `text` | Yes | Unique; RSA-encrypted hex at rest (no prefix) |
| `name` | `name` | `text` | No | RSA-encrypted hex at rest |
| `image` | `image` | `text` | No | RSA-encrypted hex at rest |
| `password_hash` | `passwordHash` | `text` | No | Format `<saltHex>:<iterations>:<hashHex>` (`null` for Google-only users) |
| `totp_secret` | `totpSecret` | `text` | No | Base32 secret, RSA-encrypted at rest |
| `totp_enabled` | `totpEnabled` | `boolean` | Yes | `false` until user confirms QR code on `/login/verify` |
| `is_demo` | `isDemo` | `boolean` | Yes | `false` for normal test users |
| `last_seen_at` | `lastSeenAt` | `timestamptz` | No | Updated on sign-in |
| `created_at` | `createdAt` | `timestamptz` | Yes | ISO timestamp |

---

## 3. `memberships` (cleared)
Links each user to a library with a role. New sign-ups automatically receive a `member` row in the default library. To promote a user to `admin` or `librarian`, update `role` in `public.app_documents` where `collection = 'memberships'`.

| Relational column | JSON key (`app_documents`) | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | `_id` | `text` (UUID) | Yes | Primary key |
| `library_id` | `libraryId` | `text` | Yes | FK → `libraries.id` |
| `user_id` | `userId` | `text` | Yes | FK → `users.id` |
| `role` | `role` | `text` | Yes | One of `admin`, `librarian`, `member` |
| `created_at` | `createdAt` | `timestamptz` | Yes | ISO timestamp |

Unique constraint: `(library_id, user_id)`.

---

## 4. `books` (kept — 56 rows)
| Relational column | JSON key (`app_documents`) | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | `_id` | `text` (UUID) | Yes | Primary key |
| `library_id` | `libraryId` | `text` | Yes | FK → `libraries.id` |
| `title` | `title` | `text` | Yes | Book title |
| `author` | `author` | `text` | Yes | Book author |
| `isbn`, `genre`, `publisher`, `description`, `cover_url`, `location` | same (camelCase) | `text` | No | Optional metadata |
| `tags` | `tags` | `text[]` | Yes | Default `{}` |
| `published_year`, `pages` | `publishedYear`, `pages` | `integer` | No | Optional |
| `language` | `language` | `text` | Yes | Default `en` |
| `created_by_id` | `createdById` | `text` | No | FK → `users.id` (`null` after cleanup) |
| `created_at`, `updated_at` | `createdAt`, `updatedAt` | `timestamptz` | Yes | ISO timestamps |

---

## 5. `copies` (kept — 90 rows)
Physical items linked to `books`.

| Relational column | JSON key (`app_documents`) | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | `_id` | `text` (UUID) | Yes | Primary key |
| `book_id` | `bookId` | `text` | Yes | FK → `books.id` |
| `barcode` | `barcode` | `text` | Yes | Unique, e.g. `CEN-00001` |
| `condition` | `condition` | `text` | Yes | `new`, `good`, `fair`, `poor`, `damaged` |
| `status` | `status` | `text` | Yes | `active`, `lost`, `withdrawn` |
| `note` | `note` | `text` | No | Optional |
| `acquired_at`, `created_at` | `acquiredAt`, `createdAt` | `timestamptz` | Yes | ISO timestamps |

---

## 6. `loans` (cleared)
Represents a specific physical `copy` borrowed by a `user`.

| Relational column | JSON key (`app_documents`) | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | `_id` | `text` (UUID) | Yes | Primary key |
| `library_id` | `libraryId` | `text` | Yes | FK → `libraries.id` |
| `book_id` | `bookId` | `text` | Yes | FK → `books.id` |
| `copy_id` | `copyId` | `text` | Yes | FK → `copies.id` (only 1 open loan per copy) |
| `user_id` | `userId` | `text` | Yes | FK → `users.id` |
| `issued_by_id` | `issuedById` | `text` | No | FK → `users.id` (staff who checked it out) |
| `borrowed_at` | `borrowedAt` | `timestamptz` | Yes | Start of loan |
| `due_at` | `dueAt` | `timestamptz` | Yes | Set in past to test overdue loans |
| `returned_at` | `returnedAt` | `timestamptz` | No | `null` for active loans |
| `renewals` | `renewals` | `integer` | Yes | Default `0` |

---

## 7. `holds` (cleared)
Waitlist reservations for a `book`.

| Relational column | JSON key (`app_documents`) | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | `_id` | `text` (UUID) | Yes | Primary key |
| `library_id` | `libraryId` | `text` | Yes | FK → `libraries.id` |
| `book_id` | `bookId` | `text` | Yes | FK → `books.id` |
| `user_id` | `userId` | `text` | Yes | FK → `users.id` |
| `status` | `status` | `text` | Yes | `waiting`, `ready`, `fulfilled`, `cancelled`, `expired` |
| `ready_at`, `expires_at` | `readyAt`, `expiresAt` | `timestamptz` | No | Required when `status = 'ready'` |
| `created_at` | `createdAt` | `timestamptz` | Yes | ISO timestamp |

---

## 8. `fines` (cleared)
Fines are stored in integer cents.

| Relational column | JSON key (`app_documents`) | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | `_id` | `text` (UUID) | Yes | Primary key |
| `library_id` | `libraryId` | `text` | Yes | FK → `libraries.id` |
| `user_id` | `userId` | `text` | Yes | FK → `users.id` |
| `loan_id` | `loanId` | `text` | No | FK → `loans.id` |
| `amount_cents` | `amountCents` | `integer` | Yes | Must be `>= 0` |
| `reason` | `reason` | `text` | Yes | `overdue`, `lost`, `damaged` |
| `status` | `status` | `text` | Yes | `open`, `paid`, `waived` |
| `note` | `note` | `text` | No | Optional |
| `resolved_at` | `resolvedAt` | `timestamptz` | No | Set when paid/waived |
| `resolved_by_id` | `resolvedById` | `text` | No | FK → `users.id` |
| `created_at` | `createdAt` | `timestamptz` | Yes | ISO timestamp |

---

## 9. `notifications` (cleared)
| Relational column | JSON key (`app_documents`) | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | `_id` | `text` (UUID) | Yes | Primary key |
| `user_id` | `userId` | `text` | Yes | FK → `users.id` |
| `library_id` | `libraryId` | `text` | Yes | FK → `libraries.id` |
| `kind` | `kind` | `text` | Yes | `due_soon`, `overdue`, `hold_ready`, `fine` |
| `title`, `body` | `title`, `body` | `text` | Yes | Fallback English text |
| `href` | `href` | `text` | No | Optional in-app link, e.g. `/loans` |
| `dedupe_key` | `dedupeKey` | `text` | Yes | Unique string preventing duplicate reminders |
| `i18n` | `i18n` | `jsonb` | No | Optional `{ title, body }` message keys |
| `read_at`, `emailed_at` | `readAt`, `emailedAt` | `timestamptz` | No | Nullable |
| `created_at` | `createdAt` | `timestamptz` | Yes | ISO timestamp |

---

## 10. `reviews` (cleared)
| Relational column | JSON key (`app_documents`) | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | `_id` | `text` (UUID) | Yes | Primary key |
| `book_id` | `bookId` | `text` | Yes | FK → `books.id` |
| `user_id` | `userId` | `text` | Yes | FK → `users.id` |
| `rating` | `rating` | `integer` | Yes | Between `1` and `5` |
| `body` | `body` | `text` | No | Optional review text |
| `created_at` | `createdAt` | `timestamptz` | Yes | ISO timestamp |

Unique constraint: `(book_id, user_id)`.

---

## 11. `activity` (cleared)
Audit log of library actions.

| Relational column | JSON key (`app_documents`) | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `id` | `_id` | `text` (UUID) | Yes | Primary key |
| `library_id` | `libraryId` | `text` | Yes | FK → `libraries.id` |
| `actor_id` | `actorId` | `text` | No | FK → `users.id` |
| `action` | `action` | `text` | Yes | e.g. `loan.borrow`, `loan.return`, `book.add` |
| `book_id` | `bookId` | `text` | No | FK → `books.id` |
| `subject_user_id` | `subjectUserId` | `text` | No | FK → `users.id` |
| `message` | `message` | `text` | Yes | English summary |
| `i18n` | `i18n` | `jsonb` | No | Optional message key + params |
| `created_at` | `createdAt` | `timestamptz` | Yes | ISO timestamp |

---

## Quick manual repopulation order
1. Create test accounts via **`/signup`** (auto-encrypts fields, hashes passwords, assigns `member` in the default library, and enforces QR 2FA setup).
2. *(Optional)* Promote one account to `admin` in `public.app_documents` (`collection = 'memberships'`, set `document.role = 'admin'`).
3. Borrow books, place holds, write reviews, etc. via the UI — `loans`, `holds`, `fines`, `notifications`, `reviews`, and `activity` populate automatically.
4. *(Alternative)* Run `npm run db:reset` if you ever want to wipe everything and restore the original stock demo data.

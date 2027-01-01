# BooksNow · Mini Library Management System

A small but complete library system: manage books and their physical copies, check them in and out, search the catalogue, run waitlists and fines, and message a human librarian. It runs several libraries side by side and is available in English, French, Spanish and Italian.

- **Design decisions and trade-offs:** [docs/DECISIONS.md](docs/DECISIONS.md)

## Try it

Sign up with email addresses you control. Every new account starts as a member and must enroll in TOTP before accessing the app. To demonstrate staff roles, bootstrap the first admin as described below, then use the Members page to assign librarian access. The seeded sample profiles are not login accounts.

## How it meets the brief

The implementation checklist is maintained in [Feature Status](docs/FEATURE_STATUS.md).

**Core**
- **Book management:** add, edit and delete books with title, author, ISBN, genre, tags, year, publisher, pages, language, description, cover and shelf. Each book has barcoded copies with a condition and status. CSV import and export. Typing or scanning an ISBN fills in the details from Open Library.
- **Check-in / check-out:** members borrow and return their own books; librarians lend to any member and check books in at the desk by scanning or typing a barcode. Due dates, renewals, waitlists with reserved copies, and automatic late fees.
  *The brief uses "checked in" for borrowed and "checked out" for returned, the reverse of library usage, so the app avoids the terms with plain **Borrow / Return** buttons.*
- **Search:** instant search across title, author, ISBN, genre, tags, publisher and copy barcodes, with filters and sorting.

**Bonus**
- **Supabase database** with server-only database access, plus a daily job for reminders and the demo reset.
- **Authentication with roles:** admin, librarian and member, set per library and checked on the server for every action, not just hidden in the UI.
- **Librarian support inbox:** members see only their own issues; librarians and admins share a library-scoped queue, can read complete chat histories, and resolve any issue. New message bodies use custom P-256 EC-ElGamal encryption with HMAC-SHA-256 integrity and a versioned ECC key; legacy ECC version-two messages remain readable with the retained initial key.
- **AI features** (free, no API key): an "Ask the Librarian" chat that only recommends books the library has, natural-language "smart search", personal picks, and auto-written book descriptions. Each has a non-AI fallback.
- **Extras:** several libraries with their own rules, fines, notifications, reports with CSV exports, an activity log, a public catalogue, four languages, system-aware dark mode with a persisted preference, and a mobile layout.

## Run it locally

Requirements: **Node.js 20.9+** and a Supabase project. Copy the Supabase settings from `.env.local` into your local environment, set `SUPABASE_SECRET_KEY` to the project server secret, and generate the encryption keys:

```bash
npm install
npm run db:generate-rsa-keys
# Add the generated RSA_* values to your local environment and protect RSA_PRIVATE_EXPONENT.
npm run db:generate-rsa-keys -- --kek
# Add the generated RSA_KEK_* values to your local environment and protect RSA_KEK_PRIVATE_EXPONENT.
npm run db:generate-support-key
# Add SUPPORT_ECC_PRIVATE_KEY_B64 to the server environment and back it up securely.
# Apply supabase/migrations/20261231010000_app_documents.sql in the Supabase SQL Editor.
# Also apply rsa_key_management, rsa_rotation_lifecycle, sensitive_record_encryption,
# sensitive_record_mirror_encryption, sensitive_record_field_columns, and
# support_ecc_key_management migrations.
npm run db:setup
npm run dev
```

Open http://localhost:3000 and pick a demo account. This cutover starts with a fresh Supabase database and seeds the sample library data; it does not copy records from the old MongoDB database.
In PowerShell, use `npm.cmd` instead of `npm` if the execution policy blocks `npm.ps1`.

| Command | What it does |
| --- | --- |
| `npm test` | Run the automated test suite |
| `npm run lint` / `npm run typecheck` | Static checks |
| `npm run build && npm start` | Production build |
| `npm run db:reset` | Wipe and reload the sample data (stop the dev server first) |
| `npm run db:grant-admin -- --email <email> --library <slug>` | Promote an existing member to admin after explicit confirmation |
| `npm run db:grant-admin -- --email <email> --all-libraries` | Grant admin access across every current library after explicit confirmation |
| `npm run db:rotate-support-ecc-key` | Stage and activate a new support ECC key while retaining old keys for decryption |

### First admin access

First sign up with an email address you control and complete TOTP enrollment. Then run `npm run db:grant-admin -- --email you@example.com --library central` and type `GRANT ADMIN` at the confirmation prompt. To grant access in every current library, use `--all-libraries`; it creates an admin membership for this account in any library it has not joined yet. The command does not create an account, set a password, or bypass two-factor authentication. Sign in with the password you chose during sign-up and your authenticator code. Use the Admin Members page to assign librarian access to other registered accounts. Do not edit encrypted memberships directly in Supabase SQL.

Configure `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, the server-only `SUPABASE_SECRET_KEY`, `AUTH_SECRET`, the data-key `RSA_*` variables, and the server-only `RSA_KEK_*` variables from `.env.example`. The publishable key is public; the Supabase secret, all RSA private exponents, and the KEK private exponent must never be exposed in client code. Back up private keys securely: losing a key makes data encrypted with it unrecoverable. `DEBUG_SESSION_TIMEOUT_SECONDS` overrides the JWT session timeout (default: 24 hours, or 86,400 seconds from sign-in); `CRON_SECRET`, `RESEND_API_KEY`, and `EMAIL_FROM` are optional.

The support inbox needs an initial `SUPPORT_ECC_PRIVATE_KEY_B64` P-256 scalar. `npm run db:generate-support-key` generates it using the platform secure random source. On first use, the server derives its public point and registers it in the ECC key registry. Public points are stored in Supabase; private scalars remain in server-only environment variables. New messages use version-three envelopes that record the key version. Earlier ECC version-two messages have no key version and use `SUPPORT_ECC_LEGACY_KEY_VERSION` (default `support-ecc-v1`). Keep the initial and retired private-key variables backed up so old messages remain readable.

The active public key is available from `GET /api/support-keys`; that endpoint never returns private key material. Apply `supabase/migrations/20270101070000_support_ecc_key_management.sql` before using the registry. Rotate the key with `npm run db:rotate-support-ecc-key`; the script stages a new version, activates it in Supabase, and keeps prior private-key references available for existing messages. Rotation does not re-encrypt old messages. For hosted deployments, provision the new versioned private-key secret before activating it, and restart app instances after rotation.

Support message bodies use custom from-scratch P-256 EC-ElGamal and HMAC-SHA-256. Legacy version-one AES-GCM messages were removed from the connected demo database; the database rejects AES-GCM envelopes while accepting retained version-two and new version-three ECC messages. This custom BigInt ECC is an academic implementation, not constant-time or production-reviewed, so do not use it to protect real personal data. Support chat is encrypted at rest, not end-to-end; the server decrypts messages only after enforcing the current user's role and library scope.

### RSA key management

Apply `supabase/migrations/20270101000000_rsa_key_management.sql`, `supabase/migrations/20270101010000_rsa_rotation_lifecycle.sql`, `supabase/migrations/20270101020000_sensitive_record_encryption.sql`, `supabase/migrations/20270101030000_sensitive_record_mirror_encryption.sql`, and `supabase/migrations/20270101040000_sensitive_record_field_columns.sql` in order, then generate and configure both RSA key pairs:

```bash
npm run db:generate-rsa-keys -- --kek
npm run db:generate-rsa-keys
```

The KEK private exponent (`RSA_KEK_PRIVATE_EXPONENT`) is server-only and should be backed up separately. It decrypts the encrypted payload in the `rsa_key_records` table. The payload contains the RSA key public values and the environment-variable name that holds the private exponent.

User ciphertexts include their RSA key version, so the server can decrypt values using retired keys while a migration is in progress. The server loads active/decryption keys from the Supabase registry and resolves private exponents from server-only environment variables. `GET /api/keys` returns only the active public modulus, exponent, and key version; private values are never sent to clients.

Sensitive user-linked records use the same versioned RSA keyring. User, membership, loan, hold, fine, notification, review, and activity JSON documents are encrypted as payloads and transparently decrypted by the server before application queries. Their normalized Supabase Realtime mirrors keep the existing field-named columns, with each non-null value stored as its own versioned RSA ciphertext; only the random row ID remains plaintext. The database trigger rejects protected writes without a complete per-field ciphertext projection. Public library, book-catalog, and copy-inventory records remain outside this sensitive-only scope. The `app_documents` table retains random row IDs and RSA-encrypted lookup tokens for uniqueness constraints; an open-loan flag is retained as minimal index metadata. Existing sensitive records are encrypted during database initialization.

The RSA SQL migrations are a one-time database setup prerequisite. For each local demo rotation, stop every app instance and background job, back up `.env.local` and the database, then run this single command:

```bash
npm run db:rotate-rsa-key
```

Type `ROTATE` at the confirmation prompt. The command checks that the database migrations are present, stages a new key and its private exponent in ignored `.env.local`, migrates protected records in stable batches, verifies every payload and lookup token with the new key, and switches the active key transactionally. If interrupted before activation, rerun the same command; already-migrated records are skipped. A completed activation needs no rerun. The previous key remains retired and is needed to read any data still carrying its version. Keep all retired private-key secrets and KEK backups until you have independently verified the migration and backups. Restart app instances after activation. For a prepared maintenance window in a non-interactive terminal, `--yes` skips the confirmation prompt.

This rotation script is for the local academic demo: it writes new secrets to `.env.local` and is not a hosted secret-manager workflow. Never put private exponents in a `NEXT_PUBLIC_*` variable or expose them through the public-key endpoint.

### Support ECC key management

The support ECC key registry follows the same lifecycle pattern as the RSA registry. `support_ecc_key_records` stores each P-256 public point, key version, status, timestamps, and a KEK-encrypted reference to the private-key environment variable. The private scalar itself is never written to Supabase. Row-level security is enabled, and only the server service role can access the registry. `GET /api/support-keys` returns only the active version and public point.

The first configured key is registered as `support-ecc-v1` when the support key registry is first used. New support messages use envelope version 3 and include their ECC key version. Existing version-two messages have no key-version field, so the app resolves them with `SUPPORT_ECC_LEGACY_KEY_VERSION` (default `support-ecc-v1`). Retired keys remain in the server keyring for decryption; do not remove their environment variables while messages still use them.

After applying `supabase/migrations/20270101070000_support_ecc_key_management.sql`, stop app instances/jobs, back up `.env.local`, and rotate with:

```bash
npm run db:rotate-support-ecc-key
```

The local demo command writes a new scalar such as `SUPPORT_ECC_V2_PRIVATE_KEY_B64` to ignored `.env.local`, registers the new key as prepared, and calls the database activation function to retire the previous active key and activate the new one. It does not rewrite existing messages. Keep backups of `.env.local`; for hosted environments, add the new versioned secret to the server environment before activation. Restart app instances after rotation. This is academic key-management behavior, not a production secret-manager workflow.

The app keeps Auth.js credentials/JWT sessions; it does not use Supabase Auth or Supabase's session-refresh middleware. All database operations run server-side using the Supabase secret key. User email, name, and image fields are encrypted/decrypted by the custom RSA module. It follows the supplied textbook RSA example and is for the project requirement only; textbook RSA has no secure padding and must not be used to protect real production personal data.

## Deploy

1. Import the repo in Vercel and configure the Supabase URL, publishable key, and server-only secret.
2. Set `AUTH_SECRET`, the data RSA key values, all three `RSA_KEK_*` values, the initial and retained `SUPPORT_ECC_*_PRIVATE_KEY_B64` values, and `CRON_SECRET`.
3. Apply the app-documents, RSA key-management, RSA rotation-lifecycle, sensitive-record-encryption, sensitive-record-mirror-encryption, sensitive-record-field-columns, and support ECC key-management SQL migrations in the Supabase SQL Editor, then deploy. The app seeds sample data if the database is empty; MongoDB records are not migrated.

## Tech

Next.js 16 (App Router, Server Actions) · TypeScript · Tailwind CSS + shadcn/ui · Supabase Postgres · Auth.js · Vitest · GitHub Actions · Vercel.

BooksNow retains its existing document-shaped domain API over a Supabase JSONB table to minimize behavior changes during the database swap. PostgreSQL constraints protect key uniqueness, and domain tests use an isolated in-memory store.

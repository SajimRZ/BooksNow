# BooksNow

BooksNow is a multi-library web application for managing catalogues, physical book copies, borrowing, fines, waitlists, reviews, reports, notifications, and librarian support.

The project is built with Next.js 16, React 19, TypeScript, Supabase/PostgreSQL, and Auth.js. It combines a complete academic library-management workflow with the cryptography and access-control concepts required for CSE447.

## Project Overview

Each library in BooksNow has its own:

- Catalogue and physical copy inventory
- Circulation rules and loan limits
- Fines and lost-item fees
- Members and staff
- Notifications and activity records
- Reports and support queue

The same account can hold a different role in each library. For example, a user may be a member in one library and an administrator or librarian in another.

## Core Features

### Catalogue and physical copies

- Create, read, update, and delete books
- Store title, author, ISBN, genre, tags, publication year, publisher, pages, language, description, cover, and shelf location
- Add or remove physical copies
- Assign copy barcodes and condition/status values
- Import books from CSV
- Export catalogue and report data
- Autofill selected ISBN metadata from Open Library
- Search by title, author, ISBN, genre, tags, publisher, or barcode

### Circulation

- Borrow books as a member
- Librarians or administrators can issue books to members
- Return books through member or desk workflows
- Renew eligible loans
- Join and cancel waitlists
- Reserve the next available copy for waiting members
- Apply overdue, lost-item, and damaged-copy fines
- Record fine payments or waived fines
- Prevent borrowing while an account reaches the library fine threshold

### Member experience

- View personal loans and ready reservations
- Track overdue and due-soon books
- View fine balances
- Read and write book reviews
- Update profile name, email, and image
- Create, read, and resolve private librarian support issues
- Switch between available languages
- Use a responsive mobile and desktop interface

### Staff and administrator tools

- Manage books and physical copies
- Use barcode-based desk check-in
- Search members and assign library roles
- Manage fines and library circulation rules
- Answer shared, library-scoped support issues
- View activity logs and library reports
- Export report data
- Create additional libraries
- Reset seeded demo data when demo mode is enabled

### Additional features

- Public catalogue pages
- Personal recommendations and reading picks
- "Ask the Librarian" assistance with an inventory-aware fallback
- Natural-language catalogue search assistance
- Automated book-description and recommendation fallbacks
- Email reminders for configured deployments
- English, French, Spanish, and Italian interface text
- System-aware dark mode
- Library notifications and unread counters

## User Roles

| Role | Scope | Main permissions |
|---|---|---|
| Member | Selected library | Browse, review, borrow, return, renew, hold, manage profile, and communicate with librarians |
| Librarian | Selected library | Manage catalogue and copies, circulate books, manage fines, use the support inbox, and view reports/activity |
| Admin | Selected library | Perform librarian operations plus manage users and roles, library settings, keys, and demo reset |

Permissions are checked by the server in both protected pages and Server Actions. Navigation visibility is a convenience; it is not the authorization boundary.

## System Architecture

```text
Browser
  |
  | Email/password or Google Sign-In
  v
Auth.js + TOTP Verification
  |
  v
Next.js App Router / Server Actions
  |
  +--> Catalogue and circulation domain logic
  +--> Review and profile logic
  +--> Librarian support logic
  +--> Reports and activity logic
  +--> Library membership and RBAC checks
  |
  +--> Cryptography layer
  |      |-- RSA sensitive-record protection
  |      |-- P-256 ECC-ElGamal support messages
  |      |-- SHA-256 password hashing
  |      |-- HMAC-SHA-256 integrity checks
  |      +-- TOTP
  |
  v
Supabase/PostgreSQL
  |
  +--> Public library/catalog/copy tables
  +--> App documents
  +--> Sensitive record mirrors
  +--> RSA key registry
  +--> Realtime publication
```

All protected application database operations use a server-only Supabase client. Public catalogue pages do not expose protected user or circulation operations.

## Authentication and Accounts

### Sign-up and login

- Email/password registration is validated in `src/lib/actions/auth.ts`
- Google Sign-In uses server-side Google ID-token verification
- Every account is assigned a default Member role for the default library
- Passwords are hashed before storage
- TOTP setup is mandatory before protected routes become available
- Auth.js uses a JWT session strategy
- The default session age is 30 days and can be changed for local testing

### Two-factor authentication

The TOTP implementation is in `src/lib/totp.ts` and `src/lib/two-factor.ts`.

- 20-byte random Base32 secret
- RFC 6238
- HMAC-SHA1
- Six-digit codes
- 30-second period
- Verification across the previous, current, and next time windows
- Local QR code generation for authenticator-app setup

## Cryptography

BooksNow implements the CSE447 cryptographic requirements in project-owned TypeScript modules.

### Password hashing

`src/lib/password-hash.ts` implements:

- From-scratch SHA-256
- A unique 16-byte random salt for each password
- 10,000 SHA-256 stretching iterations by default
- Storage as `<salt>:<iterations>:<digest>`
- Constant-time digest comparison
- Automatic migration of legacy plaintext password values during database initialization

### RSA

`src/lib/user-encryption.ts` implements the project RSA workflow:

- 2048-bit RSA key generation
- Big-integer modular exponentiation
- Public modulus and exponent encryption
- Private exponent decryption
- Versioned ciphertext such as `rsa-v1:<ciphertext>`
- Byte-block encoding with a payload length
- Retired-key decryption during migration

The RSA module protects sensitive user-linked records and field values. It follows the textbook RSA approach used for the course and is not intended to protect real personal information in a production system.

### RSA key management

The key-management module provides:

- Active RSA key
- Prepared, retired, and revoked key states
- A separate RSA Key-Encryption-Key for key envelopes
- Public active-key metadata through `/api/keys`
- Server-only private exponent environment variables
- Stable-batch RSA record migration
- Transactional activation and retirement
- Verification of payloads and lookup values

Private exponents are never returned to the browser or written into public client configuration.

### P-256 ECC-ElGamal

`src/lib/ecc.ts` and `src/lib/support-crypto.ts` implement P-256 support-message encryption:

- P-256 curve parameters
- Random ephemeral scalars
- Elliptic-curve point addition and scalar multiplication
- Plaintext-to-point encoding
- Ephemeral and recipient public-key points
- ECC-ElGamal version-two message envelopes
- HMAC-SHA-256 integrity protection

The ECC implementation is designed for this academic project, not constant-time production use.

### HMAC

`src/lib/mac.ts` implements:

- From-scratch HMAC-SHA1 for TOTP compatibility
- From-scratch HMAC-SHA256 for support-message integrity
- Constant-time string comparison

## Sensitive Data Storage

The Supabase database stores protected application domains through `app_documents`.

Sensitive document collections include:

- Users
- Memberships
- Loans
- Holds
- Fines
- Notifications
- Reviews
- Activity

For these collections:

- Complete JSON payloads are RSA-protected
- Ciphertext key versions are retained
- Normalized realtime mirror columns receive per-field ciphertext
- Random row IDs remain usable as plaintext identifiers
- Encrypted lookup values support uniqueness constraints
- Database triggers validate protected write projections
- Server-side database adapters decrypt values before application queries

Public libraries, books, and copy inventory remain outside the sensitive-record encryption scope.

## Routes

| Area | Route |
|---|---|
| Public catalogue | `/catalog` |
| Login | `/login` |
| Sign-up | `/signup` |
| TOTP verification | `/login/verify` |
| Dashboard | `/dashboard` |
| Catalogue management | `/books` |
| Book detail | `/books/[id]` |
| Loans and fines | `/loans` |
| Librarian support | `/assistant` |
| Members and roles | `/members` |
| Reports | `/reports` |
| Activity | `/activity` |
| Profile and settings | `/settings` |
| Public RSA key metadata | `/api/keys` |

Routes and Server Actions validate both authentication and the role needed for the operation. Member routes are restricted to the selected library where relevant.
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

## Technology Stack

| Area | Technology |
|---|---|
| Framework | Next.js 16 App Router |
| UI | React 19, Tailwind CSS, shadcn/ui |
| Language | TypeScript |
| Database | Supabase/PostgreSQL |
| Authentication | Auth.js with credentials and Google Sign-In |
| Validation | Zod |
| Charts | Recharts |
| Barcode scanning | ZXing |
| QR codes | `qrcode` |
| Testing | Vitest |
| External catalogue | Open Library |
| Hosting | Vercel |

## Local Setup

Requirements:

- Node.js 20.9 or newer
- A Supabase project
- A server-only Supabase secret key
- Auth and encryption environment values

```bash
npm install
cp .env.example .env.local
```

Configure Supabase and authentication values in `.env.local`, then generate the RSA keys:

```bash
npm run db:generate-rsa-keys -- --kek
npm run db:generate-rsa-keys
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
Open `http://localhost:3000`.

In PowerShell, use `npm.cmd` if `npm.ps1` execution is restricted.

## Environment Variables

The template is available in [.env.example](.env.example).

Required for normal local operation:

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Public Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Public Supabase publishable key |
| `SUPABASE_SECRET_KEY` | Server-only Supabase secret key |
| `AUTH_SECRET` | Auth.js/JWT signing secret |
| `RSA_PUBLIC_MODULUS` | Active RSA data-key public modulus |
| `RSA_PUBLIC_EXPONENT` | Active RSA data-key public exponent |
| `RSA_PRIVATE_EXPONENT` | Server-only active RSA private exponent |
| `RSA_ACTIVE_KEY_VERSION` | Active data-key version |
| `RSA_KEK_PUBLIC_MODULUS` | RSA KEK public modulus |
| `RSA_KEK_PUBLIC_EXPONENT` | RSA KEK public exponent |
| `RSA_KEK_PRIVATE_EXPONENT` | Server-only RSA KEK private exponent |
| `SUPPORT_ECC_PRIVATE_KEY_B64` | P-256 support-message private scalar |

Optional variables:

- `NEXT_PUBLIC_GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_ID`
- `DEBUG_SESSION_TIMEOUT_SECONDS`
- `DEBUG_BYPASS_OTP`
- `DEMO_MODE`
- `DEMO_RESET`
- `CRON_SECRET`
- `RESEND_API_KEY`
- `EMAIL_FROM`

Do not expose private exponents or server secrets in `NEXT_PUBLIC_*` variables.

## First Admin Setup

Create an account through `/signup` and complete TOTP enrollment. Then use the server utility:

```bash
npm run db:grant-admin -- --email you@example.com --library central
```

The command asks for explicit confirmation. It requires the account to exist and does not bypass password or TOTP verification.

For every current library:

```bash
npm run db:grant-admin -- --email you@example.com --all-libraries
```

Use the Members page to assign Librarian or Member roles after the first Admin account exists.

## Database Setup and Reset

Apply migrations before starting the application against a fresh database:

```bash
npm run db:setup
```

To reset a demo database:

```bash
npm run db:reset
```

Stop the development server before resetting the database.

The reset and seed workflow is intended for the local academic demo. It should not be used against shared or real user data.

## Key Rotation

Before rotating:

1. Stop application instances and background jobs
2. Back up `.env.local`
3. Back up Supabase
4. Preserve all retired private-key secrets

Run:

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

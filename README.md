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
```

Apply the SQL migrations in `supabase/migrations/` in filename order through the Supabase SQL Editor, starting with the app-document migration and continuing through the RSA and sensitive-record migrations.

Then initialize and run the application:

```bash
npm run db:setup
npm run dev
```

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

Confirm with `ROTATE`. The script stages a prepared key, migrates protected records in batches, verifies payloads and lookup values, activates the new key, and retires the previous key. It can resume if interrupted before activation.

For a prepared maintenance window:

```bash
npm run db:rotate-rsa-key -- --yes
```

Restart application instances after activation.

## Available Commands

| Command | Purpose |
|---|---|
| `npm run dev` | Start the Next.js development server |
| `npm test` | Run Vitest tests |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Generate Next types and run TypeScript checking |
| `npm run build` | Create a production build |
| `npm start` | Start the built application |
| `npm run db:setup` | Initialize and seed the database |
| `npm run db:reset` | Reset and reload the demo database |
| `npm run db:generate-rsa-keys` | Generate the RSA data key |
| `npm run db:generate-rsa-keys -- --kek` | Generate the RSA KEK |
| `npm run db:generate-support-key` | Generate the P-256 support-chat private key |
| `npm run db:rotate-rsa-key` | Rotate the active RSA data key |
| `npm run db:grant-admin -- --email <email> --library <slug>` | Grant Admin membership for one library |
| `npm run db:grant-admin -- --email <email> --all-libraries` | Grant Admin membership across every library |

## Testing

The test suite covers:

- Password hashing and verification
- RSA encryption and key management
- Sensitive record encryption
- Review encryption
- TOTP and HMAC
- P-256 ECC support messages
- Support access scope
- RBAC and CSV behavior
- Library circulation rules
- Session timeout behavior
- Database store behavior

Run all tests:

```bash
npm test
```

## Repository Structure

```text
.github/
docs/
public/
reference/
scripts/
src/
supabase/
tests/
README.md
package.json
package-lock.json
tsconfig.json
next.config.ts
vitest.config.mts
eslint.config.mjs
.env.example
```

Important source directories:

- `src/app/` - routes, pages, layouts, API handlers, and Server Actions
- `src/components/` - shared UI and application shell
- `src/lib/` - domain, authentication, cryptography, database, and permission logic
- `supabase/migrations/` - versioned database setup and encryption migrations
- `tests/` - Vitest test suites
- `scripts/` - database setup, key generation, key rotation, and admin bootstrap

## Academic Scope

This repository demonstrates the CSE447 concepts through a working library application:

- Login and registration
- Registration-data encryption
- Salted password hashing
- Mandatory TOTP
- RSA key generation and key management
- P-256 ECC support-message encryption
- HMAC integrity verification
- Library-scoped role-based access control
- JWT session handling
- Profile and review management
- Review of ciphertext evidence

The custom RSA and ECC implementations are intentionally academic. They use textbook or educational implementations and do not include all production cryptographic padding, constant-time, hardware key, or secret-management requirements.

## Documentation

- [Feature status](docs/FEATURE_STATUS.md)
- [Architecture and design decisions](docs/DECISIONS.md)
- [.env.example](.env.example)

# BooksNow · Mini Library Management System

A small but complete library system: manage books and their physical copies, check them in and out, search the catalogue, run waitlists and fines, and message a human librarian. It runs several libraries side by side and is available in English, French, Spanish and Italian.

- **Design decisions and trade-offs:** [docs/DECISIONS.md](docs/DECISIONS.md)

## Try it

Pick a demo account on the login page (one click, no password). The data resets every night at 04:00 UTC, so feel free to change things.

| Account | Role | Try this |
| --- | --- | --- |
| Jordan | Member | Borrow, return and renew books, join a waitlist, check the 🔔 notifications, message a librarian privately |
| Sam | Librarian | Check books in at the desk by barcode (e.g. `CEN-00021`), lend a specific copy, record fine payments, answer support issues |
| Alex | Admin | Everything above, plus roles, each library's rules, opening a new library and resetting the demo |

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
- **Librarian support inbox:** members see only their own issues; librarians and admins share a library-scoped queue, can read complete chat histories, and resolve any issue. Message bodies are encrypted at rest and authenticated with P-256 ECDH-derived AES-GCM keys plus HMAC-SHA-256.
- **AI features** (free, no API key): natural-language "smart search", personal picks, and auto-written book descriptions. The former AI chat has been replaced by the human librarian inbox.
- **Extras:** several libraries with their own rules, fines, notifications, reports with CSV exports, an activity log, a public catalogue, four languages, dark mode and a mobile layout.

## Run it locally

Requirements: **Node.js 20.9+** and a Supabase project. Copy the Supabase settings from `.env.local` into your local environment, set `SUPABASE_SECRET_KEY` to the project server secret, and generate the encryption keys:

```bash
npm install
npm run db:generate-rsa-keys
# Add the generated RSA_* values to your local environment and protect RSA_PRIVATE_EXPONENT.
npm run db:generate-support-key
# Add SUPPORT_ECC_PRIVATE_KEY_B64 to the server environment and back it up securely.
# Apply supabase/migrations/20261231010000_app_documents.sql in the Supabase SQL Editor.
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

Configure `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, the server-only `SUPABASE_SECRET_KEY`, `AUTH_SECRET`, the three `RSA_*` variables, and `SUPPORT_ECC_PRIVATE_KEY_B64` from `.env.example`. The publishable key is public; the Supabase secret and private keys must never be exposed in client code. Keep the support ECC key stable and back it up securely: losing or replacing it makes existing support messages unreadable. The support chat is encrypted at rest, not end-to-end; the server decrypts only after enforcing the current user's role and library scope. `DEBUG_SESSION_TIMEOUT_SECONDS` overrides the JWT session timeout (default: 30 days); `CRON_SECRET`, `RESEND_API_KEY`, and `EMAIL_FROM` are optional.

The app keeps Auth.js credentials/JWT sessions; it does not use Supabase Auth or Supabase's session-refresh middleware. All database operations run server-side using the Supabase secret key. User email, name, and image fields are encrypted/decrypted by the custom RSA module. It follows the supplied textbook RSA example and is for the project requirement only; textbook RSA has no secure padding and must not be used to protect real production personal data.

## Deploy

1. Import the repo in Vercel and configure the Supabase URL, publishable key, and server-only secret.
2. Set `AUTH_SECRET`, `RSA_PUBLIC_MODULUS`, `RSA_PUBLIC_EXPONENT`, `RSA_PRIVATE_EXPONENT`, `SUPPORT_ECC_PRIVATE_KEY_B64`, and `CRON_SECRET`.
3. Apply the SQL migration in the Supabase SQL Editor, then deploy. The app seeds sample data if the database is empty; MongoDB records are not migrated.

## Tech

Next.js 16 (App Router, Server Actions) · TypeScript · Tailwind CSS + shadcn/ui · Supabase Postgres · Auth.js · Vitest · GitHub Actions · Vercel.

BooksNow retains its existing document-shaped domain API over a Supabase JSONB table to minimize behavior changes during the database swap. PostgreSQL constraints protect key uniqueness, and domain tests use an isolated in-memory store.

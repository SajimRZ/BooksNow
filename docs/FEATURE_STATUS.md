# BooksNow Feature Status

Last updated: 2027-01-01

This document tracks implementation of the requirements in `.txt`. Update it whenever a feature is implemented or changed.

## Status summary

| Status | Meaning |
| --- | --- |
| Implemented | The feature is present and integrated |
| Partial | Some required behavior exists, but important requirements remain |
| Missing | The feature is not implemented |

| Feature | Status | Implementation evidence |
| --- | --- | --- |
| 1. Login and registration | Implemented | Email/password registration and login, Google Sign-In (ID token verification via `google-auth-library`), and JWT session handling |
| 2. Registration data encryption | Partial (academic) | Custom textbook RSA encrypts email, name, and image; other registration data is not covered |
| 3. Password hashing and salting | Implemented | From-scratch SHA-256 (FIPS 180-4) with per-user CSPRNG salt, key stretching (10,000 rounds), and constant-time verification |
| 5. Two-step authentication | Implemented | Mandatory sign-up QR code setup (local `qrcode`) + from-scratch RFC 6238 TOTP (HMAC-SHA1, universal app compatibility) enforced on every login |
| 6. Key management | Implemented (academic) | Versioned RSA and P-256 ECC registries, server-only private-key environment references, public-key endpoints, and server-side activation/rotation |
| 7. User and post/profile operations | Partial | Book reviews support create/view/edit; review bodies are RSA-encrypted at rest; profile editing is implemented; general posts are not implemented |
| 8. Encrypted critical data storage | Partial | Sensitive user-linked values are encrypted separately in their matching mirror columns; public library/catalog/copy records remain plaintext, and password values are stored as salted hashes |
| 9. Message authentication codes | Partial | From-scratch RFC 2104 HMAC-SHA256 implemented (`src/lib/mac.ts`), used by TOTP and support-message integrity; other persisted record integrity tags are not wired |
| 10. Exclusive asymmetric encryption | Implemented (academic) | Protected user-linked data uses custom RSA; new support messages use custom P-256 EC-ElGamal envelopes with a key version. HMAC is used for integrity, not encryption |
| 11. Role-based access control | Implemented | Separate admin, librarian, and member permissions, including the library-scoped support queue |
| 12. Secure session management | Partial | JWT sessions and protected cookies exist; custom hijacking controls remain absent |
| 13. Human librarian support chat | Implemented | Per-library issues, private member inboxes, shared staff queue, persistent history, replies, and issue resolution |

## Feature details

### 1. Login and registration

Status: Implemented

- Registration UI: `src/app/signup/signup-card.tsx`
- Login UI: `src/app/login/login-card.tsx`
- Google Sign-In button: `src/components/google-sign-in-button.tsx`
- Google ID token verification & user upsert: `src/lib/google-auth.ts`
- Google Sign-In API route: `src/app/api/auth/google/route.ts`
- Registration and sign-in actions: `src/lib/actions/auth.ts`
- Credential & Google Identity providers and JWT configuration: `src/auth.ts`
- JWT timeout helpers: `src/lib/auth-session.ts`
- Debug timeout tests: `tests/auth-session.test.ts`

Session behavior:

- Uses Auth.js with the JWT strategy.
- Supports email/password (`credentials`) and Google Sign-In (`google-onetap`) after server-side ID token verification using `google-auth-library` (`OAuth2Client.verifyIdToken`).
- New Google users are inserted through the encrypted `users` adapter (`email`, `name`, and `image` encrypted at rest without the `rsa-v1:` prefix).
- Sets `iat` and `exp` claims when a user signs in.
- Rejects expired JWTs in the JWT callback.
- Uses `DEBUG_SESSION_TIMEOUT_SECONDS` to override the timeout for debugging.
- Defaults to 24 hours (86,400 seconds) from sign-in; this is not an inactivity timeout.

Note: Google Sign-In requires `NEXT_PUBLIC_GOOGLE_CLIENT_ID` (or `GOOGLE_CLIENT_ID` on the server) in `.env.local`.

Changed files:

- `src/auth.ts`
- `src/lib/google-auth.ts` - added
- `src/app/api/auth/google/route.ts` - added
- `src/components/google-sign-in-button.tsx` - added
- `src/app/login/login-card.tsx`
- `src/app/signup/signup-card.tsx`
- `.env.example`
- `src/lib/auth-session.ts` - added
- `tests/auth-session.test.ts` - added
- `.env`
- `README.md`

### 2. Registration data encryption

Status: Implemented for the project brief; not production-secure.

- User email, name, and image are encrypted before Supabase writes and decrypted after reads through the users collection adapter. The app has no contact-info field, and other user fields are not covered by this adapter.
- Existing plaintext user fields are encrypted on database initialization.
- Email lookup continues to work using deterministic textbook RSA ciphertext.
- RSA modular arithmetic, key generation, encryption, and decryption are implemented in `src/lib/user-encryption.ts`; the platform secure random generator supplies prime candidates.
- Key pairs are generated with `npm run db:generate-rsa-keys` and configured through `RSA_PUBLIC_MODULUS`, `RSA_PUBLIC_EXPONENT`, and `RSA_PRIVATE_EXPONENT`.
- The private exponent is held in the environment, not the database or source control.

Security limitation: this follows the supplied reference's textbook RSA approach without OAEP or other secure padding. It is deterministic and malleable, so it does not provide production-grade confidentiality. Do not use it for real personal data.

Changed files:

- `src/lib/user-encryption.ts` - added RSA/key-generation and field serialization.
- `src/lib/db/client.ts` - transparently protects user writes/reads and migrates existing records.
- `scripts/generate-rsa-keys.ts` - added local key generator.
- `package.json` - added `db:generate-rsa-keys`.
- `.env.example` - added RSA configuration template.
- `src/lib/db/schema.ts` - documented the boundary between plaintext app values and encrypted storage.
- `tsconfig.json` - raised the target to ES2020 for native BigInt RSA arithmetic.
- `tests/user-encryption.test.ts` - added encryption and storage round-trip tests.
- `README.md` - added key setup, security warning, and Supabase setup instructions.

### 3. Password hashing and salting

Status: Implemented

- Pure from-scratch SHA-256 (FIPS 180-4) based on `reference/23301589_ahmedreazashrafi_447_lab5.py`, implemented without built-in hashing/encryption libraries in `src/lib/password-hash.ts` (uses only `globalThis.crypto.getRandomValues` for salt generation and `TextEncoder` for UTF-8 bytes, compatible with Next.js Server/Edge).
- Each password receives a unique 16-byte random salt (`32` hex chars) and `10,000` iterations of salted SHA-256 stretching, stored as `<saltHex>:<iterations>:<hashHex>`.
  - **What "10,000 rounds of salted SHA-256 stretching" means:** Instead of running SHA-256 once (`SHA-256(salt + ":" + password)`), the output hash is fed back into SHA-256 with the same salt 9,999 more times (`hash = SHA-256(salt + ":" + hash)`). A single login only takes ~10–15 ms, which is invisible to a real user, while making every brute-force or dictionary guess ~10,000x slower for an attacker (and the unique salt prevents rainbow tables or matching identical passwords across users).
- Verification recomputes the salted stretched digest and checks equality using a constant-time comparison loop.
- New sign-ups hash passwords in `src/lib/actions/auth.ts`; logins verify against the stored hash in `src/auth.ts`.
- `hashExistingPasswords` runs on database initialization in `src/lib/db/client.ts` to migrate any legacy plaintext passwords automatically.

Changed files:

- `src/lib/password-hash.ts` - added
- `src/lib/actions/auth.ts`
- `src/auth.ts`
- `src/lib/db/client.ts`
- `src/lib/db/schema.ts`
- `tests/password-hash.test.ts` - added

### 5. Two-step authentication

Status: Implemented (mandatory for all accounts)

- Pure from-scratch **HMAC-SHA1** (RFC 3174 + RFC 2104) and **HMAC-SHA256** in `src/lib/mac.ts` (no external hashing/OTP libraries).
- Pure from-scratch **TOTP** (RFC 6238, `SHA1`, 6 digits, 30-second period, ±1 window clock-skew tolerance, Base32 encoding/decoding, constant-time comparison) in `src/lib/totp.ts` for universal compatibility with **Google Authenticator**, **Microsoft Authenticator**, **Authy**, **Apple Passwords**, **Bitwarden**, **1Password**, **Aegis**, and **2FAS**.
- Local server-side QR code generation (`qrcode` package → `data:image/png;base64,...`) — the secret key is never sent to any external QR API.
- Central verification function `verifySecondFactor(userId, code)` and `ensureTotpSecret(userId)` in `src/lib/two-factor.ts`.
- `totpSecret` is stored encrypted at rest via the existing RSA adapter (`src/lib/user-encryption.ts`).
- Optional dev-only bypass `DEBUG_BYPASS_OTP` is strictly disabled when `NODE_ENV === "production"`.

#### How 2FA works internally

1. **Mandatory setup on sign-up / first sign-in:** New accounts created via email sign-up (`src/lib/actions/auth.ts`) or Google Sign-In (`src/lib/google-auth.ts`) automatically receive a Base32 `totpSecret` (`totpEnabled: false`). Both sign-up and sign-in redirect to `/login/verify`.
2. **Server-side QR rendering:** While `totpEnabled` is `false`, `/login/verify` renders a scannable QR code (plus the copyable Base32 secret fallback) built from `otpauth://totp/BooksNow:<email>?secret=...&issuer=BooksNow&algorithm=SHA1&digits=6&period=30`.
3. **Code generation & verification:** Both server and app compute `counter = floor(unixSeconds / 30)`, calculate `HMAC-SHA1(secretBytes, counterBytes)` using our from-scratch `src/lib/mac.ts`, apply RFC 4226 dynamic truncation, and compare modulo `1,000,000` across ±1 time window (`-30s`, `0s`, `+30s`) with constant-time comparison.
4. **Enforced on every sign-in:** `src/auth.ts` always sets `token.twoFactorVerified = false` on every sign-in. `getCurrentUser()` returns `null` and `requireUser()` redirects protected routes (like `/dashboard`) to `/login/verify`. Submitting the 6-digit code runs `verifySecondFactor(token.uid, totpCode)` on the server inside the `jwt` callback, activates `totpEnabled = true` on first setup, and flips `token.twoFactorVerified = true`.
5. **Settings page:** Shows a read-only **Required & Enabled** status card (2FA cannot be turned off by users).

#### How to use 2FA

1. Create a new account on `/signup` (or sign in with an existing account that hasn't completed 2FA setup yet).
2. You are taken straight to **Set up 2FA** (`/login/verify`) showing a QR code.
3. Open your authenticator app (**Google Authenticator**, **Microsoft Authenticator**, **Authy**, **Bitwarden**, etc.) and **scan the QR code**.
4. Enter the 6-digit code shown in your app and click **Verify & enable 2FA**.
5. On every future login, you'll be asked for the current 6-digit code (or `DEBUG_BYPASS_OTP` in local dev) before reaching `/dashboard`.

#### Sign-in redirect fix (missing default membership)

- Previously, new users created via email sign-up or Google Sign-In had no row in `memberships`, so `getCurrentUser()` returned `null` and redirected `/dashboard` back to `/login`.
- Added `ensureDefaultMembership()` in `src/lib/tenancy.ts` and wired it into `signUp`, `verifyAndUpsertGoogleUser`, and `getCurrentUser` so every user always belongs to the default library as a `member`.

Changed files:

- `src/lib/password-hash.ts` - exported `sha256Bytes`
- `src/lib/mac.ts` - added from-scratch SHA-1, HMAC-SHA1, and HMAC-SHA256
- `src/lib/totp.ts` - added from-scratch Base32 + TOTP (`SHA1`)
- `src/lib/two-factor.ts` - added `ensureTotpSecret` & central `verifySecondFactor`
- `src/app/login/verify/page.tsx` & `verify-card.tsx` - mandatory local QR setup & verify screen
- `src/app/(app)/settings/two-factor-card.tsx` & `page.tsx` - read-only mandatory status card
- `src/auth.ts`, `src/lib/actions/auth.ts`, `src/lib/session.ts`, `src/types/next-auth.d.ts`, `src/lib/google-auth.ts`, `src/app/api/auth/google/route.ts`
- `src/lib/db/schema.ts`, `src/lib/user-encryption.ts`
- `supabase/migrations/20261231030000_user_totp_columns.sql` - added & applied
- `tests/totp-mac.test.ts` - added

### 6. Key management

Status: Implemented (academic)

- `scripts/generate-rsa-keys.ts` generates the data RSA pair and, with `--kek`, a separate RSA Key-Encryption-Key.
- `supabase/migrations/20270101000000_rsa_key_management.sql`, `20270101010000_rsa_rotation_lifecycle.sql`, `20270101020000_sensitive_record_encryption.sql`, `20270101030000_sensitive_record_mirror_encryption.sql`, and `20270101040000_sensitive_record_field_columns.sql` create `rsa_key_records`, enforce a single active key, provide transactional activation, move protected-record uniqueness indexes to encrypted lookup values, and store sensitive mirror values as per-column ciphertext.
- `src/lib/key-management.ts` registers keys, encrypts/decrypts key envelopes with the RSA KEK, loads the active and decrypt-only keyring, lists public key metadata, and retires or revokes records.
- `src/lib/user-encryption.ts` tags encrypted user fields with `rsa-vN:` markers, reads old and new versions during migration, and writes with the active key. Legacy unmarked ciphertext is recognized with the oldest registered key.
- `src/lib/db/client.ts` ensures an active key exists, loads versioned keys from the registry, and marks existing legacy user values before normal access.
- `src/app/api/keys/route.ts` exposes only the active public modulus, exponent, algorithm, and key version.
- `scripts/rotate-rsa-keys.ts` stages a prepared key, migrates all sensitive user-linked record payloads in stable batches, skips already-migrated records on reruns, verifies payloads and lookup values, and atomically activates the new key. The old key remains retired and available for decryption.
- Data and KEK private exponents are kept in server-side environment variables, not directly in Supabase; Supabase stores only the encrypted private-key secret reference in the key payload.
- **Operational requirement:** the rotation script is for the local academic demo and writes new secrets to ignored `.env.local`. Stop all app instances and background jobs, retain backups and all retired-key secrets, and restart app instances after activation. Hosted secret-manager rotation is not implemented.
- **Automatic one-command rotation:** after the one-time SQL migration setup, stop app instances/jobs, back up `.env.local` and the database, then run `npm run db:rotate-rsa-key` and type `ROTATE`. The command performs the rotation steps in order:
  1. Checks that the key registry, document table, sensitive-record encryption schema, and activation function are present before changing data.
  2. Reuses an existing prepared key when resuming; otherwise generates the next RSA pair, saves its secrets in ignored `.env.local`, and registers it as prepared in Supabase.
  3. Reads protected user, membership, loan, hold, fine, notification, review, and activity records in stable batches, decrypts payloads with their existing key versions, and re-encrypts them with the prepared key. Revision checks prevent overwriting a record that changed concurrently; records already on the target version are skipped.
  4. Decrypts every migrated value with the target key to verify it, then calls the Supabase activation function to make the new key active and retire the previous one.
  5. If interrupted before activation, rerun the same command: it resumes with the prepared key and skips completed fields. Keep retired private-key secrets so any remaining old-version ciphertext stays decryptable. Restart app instances after successful activation.
- The command is local-demo-only; it does not apply the one-time SQL migrations or manage hosted secret stores. A prepared maintenance window can use `npm run db:rotate-rsa-key -- --yes` to skip the interactive confirmation.
- **Security limitation:** this project’s custom textbook RSA has no secure padding and must not protect real production personal data.
- Support ECC now follows the same registry lifecycle: `support_ecc_key_records` stores public P-256 coordinates and lifecycle status; its KEK-encrypted payload binds the public metadata to a private-key environment-variable reference, never to the ECC private scalar itself. `SUPPORT_ECC_PRIVATE_KEY_B64` bootstraps `support-ecc-v1`; subsequent rotations use versioned server variables such as `SUPPORT_ECC_V2_PRIVATE_KEY_B64`.
- `GET /api/support-keys` distributes only the active public point. The ECC rotation command is `npm run db:rotate-support-ecc-key`; it stages a prepared key and activates it through `activate_support_ecc_key_version`. Retired private keys must remain configured to read messages encrypted to those versions.
- New support messages use ECC envelope version 3 and carry `keyVersion`. Existing version-two messages have no key version and continue to use `SUPPORT_ECC_LEGACY_KEY_VERSION` (default `support-ecc-v1`). Rotation does not rewrite existing messages.
- Apply `supabase/migrations/20270101070000_support_ecc_key_management.sql` before using ECC key registration, the public-key endpoint, or rotation. The migration is committed but must be applied separately to each Supabase project.
- Like the RSA rotation script, the ECC rotation script is for the local academic demo; it writes secrets to ignored `.env.local` and does not update a hosted secret manager.

Local setup commands:

```bash
npm run db:generate-rsa-keys -- --kek
npm run db:generate-rsa-keys
npm run db:rotate-rsa-key
```

### 7. Create, view, and edit posts and profiles

Status: Partial

- Book reviews support create, view, edit, and delete operations; members can delete their own review from the book page.
- The review implementation is in `src/app/(app)/books/[id]/review-form.tsx` and `src/lib/actions/misc.ts`.
- The complete review document is encrypted with the active versioned RSA key before it is stored and decrypted server-side for review reads, so other readers see the normal review rather than ciphertext. Existing review records are encrypted during database initialization.
- Random row IDs and RSA-encrypted lookup values support required uniqueness constraints. Review ratings and book/user associations are no longer plaintext in Supabase.
- RSA key rotation migrates and verifies review bodies along with user fields.
- The profile form is in `src/app/(app)/settings/profile-form.tsx`; `src/lib/actions/profile.ts` validates updates, enforces account ownership, and prevents duplicate email addresses.
- Profile reads use the decrypted user returned by the database adapter; profile updates pass through that adapter, which encrypts email, name, and image before storing them.
- There is no general text-post model.

### 8. Encrypted critical data storage

Status: Partial

Sensitive user-linked application records are RSA-encrypted at rest as complete JSON payloads in `app_documents`: user documents, memberships, loans, holds, fines, notifications, reviews, and activity. The server decrypts them at the database boundary before application logic uses them. The normalized Supabase mirrors retain the matching named columns, but each non-null value is a separate versioned RSA ciphertext; the random row ID remains visible. The trigger refuses protected writes without a complete per-field ciphertext projection. Startup backfills older envelopes, and key rotation re-encrypts and verifies both record payloads and every field projection.

The approved scope leaves library configuration, public book-catalog records, and copy inventory outside application-level encryption. Passwords are never stored as plaintext; password hashes remain salted hashes inside the encrypted user document. RSA public-key metadata remains public, private exponents remain server-only environment secrets, and the key envelope is already KEK-protected. Consequently Feature 8 remains partial under a strict interpretation that also treats public catalog/inventory data as critical. The project's custom textbook RSA is academic-only and is not production-secure.

Support message bodies are encrypted at rest with a from-scratch P-256 EC-ElGamal implementation and authenticated with from-scratch HMAC-SHA-256. The seven legacy version-one AES-GCM messages were removed from the connected demo database. The new support ECC key-management migration lets the database accept retained version-two and new version-three ECC envelopes. The UI still reports any legacy version-one envelope as unavailable if one is encountered in an imported snapshot.

Relevant files:

- `src/lib/db/client.ts`
- `src/lib/db/schema.ts`

### 9. Message authentication codes

Status: Partial

Pure from-scratch RFC 2104 **HMAC-SHA256** (`hmacSha256Bytes`, `hmacSha256Hex`, `verifyHmacSha256Hex`) is implemented in `src/lib/mac.ts` and tested against Node's `createHmac`. TOTP uses it, and support messages carry a context-bound HMAC-SHA256 integrity tag. Other persisted records are not tagged.

Relevant files:

- `src/lib/mac.ts`
- `tests/totp-mac.test.ts`

### 10. Exclusive asymmetric encryption

Status: Implemented for the academic project scope; not production-secure.

New support messages use direct P-256 EC-ElGamal point encryption: the finite-field point addition, scalar multiplication, message-to-point encoding, and point serialization are implemented in TypeScript with `BigInt`, following the algorithms in `reference/23301589_ahmedreazashrafi_lab8.py`. New version-three envelopes include the ECC key version so the server can select the corresponding retired or active private key. A from-scratch HMAC-SHA-256 authenticates the envelope and its library/issue/sender context; HMAC is an integrity mechanism, not encryption. Random scalars come from the platform's cryptographically secure random source; private ECC scalars remain server-only.

The connected database contains no version-one AES-GCM messages. After the support ECC key-management migration is applied, its envelope constraint accepts retained version-two ECC messages and new version-three messages with a key-version field in the expected format. Custom BigInt ECC is not constant-time or independently reviewed, and the message-to-point mapping is an academic adaptation rather than a standard encryption scheme. Do not rely on it for real personal or production data. The custom textbook RSA used for other protected records also has no secure padding and is not production-secure.

Relevant files:

- `src/lib/user-encryption.ts`
- `scripts/generate-rsa-keys.ts`
- `tests/user-encryption.test.ts`
- `src/lib/support-crypto.ts`
- `scripts/generate-support-key.ts`
- `tests/support-crypto.test.ts`

### 11. Role-based access control

Status: Implemented

- Roles: admin, librarian, and member.
- Permission definitions: `src/lib/permissions.ts`
- Server authorization: `src/lib/session.ts`
- Role-sensitive actions: `src/lib/actions/misc.ts`, `src/lib/actions/library.ts`, `src/lib/actions/books.ts`, `src/lib/actions/loans.ts`
- Support queue access: `src/lib/actions/support.ts` and the `support:manage` permission.

### 12. Secure session management

Status: Partial

Implemented:

- Auth.js JWT session strategy.
- Server-side session lookup and user loading.
- Configurable JWT timeout.
- Secure library-selection cookie settings in production.

Missing:

- Session hijacking detection.
- Explicit token/device binding.
- Session revocation tracking.
- Idle and absolute timeout separation.

Relevant files:

- `src/auth.ts`
- `src/lib/auth-session.ts`
- `src/lib/session.ts`
- `src/lib/actions/library.ts`
- `src/types/next-auth.d.ts`

### 13. Human librarian support chat

Status: Implemented

- Members create one issue per new question and can read/reply only to their own issues in the current library.
- Librarians and admins share a library-scoped queue, can inspect complete message history, reply, and resolve any issue.
- Message bodies use custom P-256 EC-ElGamal point encryption and a context-bound from-scratch HMAC-SHA-256. Legacy version-one messages were removed from the connected demo database; new writes use version-three envelopes with a key version, while old version-two ECC envelopes remain readable with the initial key. Issue status, sender IDs/roles, timestamps, and library IDs remain queryable metadata.
- This is not end-to-end encryption: the server holds the private key and decrypts only after application authentication and authorization.
- Generate the initial key with `npm run db:generate-support-key`; the server registers the derived public point in `support_ecc_key_records`. Private scalars are server-only environment variables and the registry stores a KEK-encrypted environment-variable reference. Losing a referenced private key prevents decryption of messages using that version.
- `GET /api/support-keys` exposes only the active public point. Rotate with `npm run db:rotate-support-ecc-key`; retired keys remain available for old messages. The support ECC registry migration must be applied before first use.
- If the key is missing, sending a message returns a localized configuration error instead of a generic failure.
- The p=23 curve from the ECC reference is used only for arithmetic test vectors; support messages use P-256. This custom BigInt ECC is educational, not constant-time or production-reviewed.
- Reference materials: `reference/23341006_muhtasimfaiyazkhan_l4.py` and `reference/23301589_ahmedreazashrafi_lab8.py`.
- The DB client cache version is updated when the collection shape changes, so Next.js development hot reload does not keep a stale DB object without the support collections.

Changed files:

- `.env.example`, `package.json`, `README.md`
- `scripts/generate-support-key.ts`
- `src/lib/support-crypto.ts`, `src/lib/actions/support.ts`, `src/lib/support-access.ts`
- `src/lib/db/schema.ts`, `src/lib/db/client.ts`
- `src/lib/permissions.ts`
- `src/app/(app)/assistant/page.tsx`, `src/app/(app)/assistant/support-inbox.tsx`; removed the unused AI chat component
- `src/components/shell/nav.ts`, `src/components/shell/app-shell.tsx`, `src/components/shell/command-menu.tsx`
- `src/i18n/messages/en.ts`, `src/i18n/messages/es.ts`, `src/i18n/messages/fr.ts`, `src/i18n/messages/it.ts`
- `tests/support-crypto.test.ts`, `tests/support-access.test.ts`, `tests/db-client.test.ts`, `tests/permissions-csv.test.ts`

## Configuration

Set the following debug-only environment variable when a shorter session is needed:

```env
DEBUG_SESSION_TIMEOUT_SECONDS=60
```

Invalid, zero, negative, or non-integer values fall back to the default of 2,592,000 seconds.

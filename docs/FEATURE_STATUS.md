# BooksNow Feature Status

Last updated: 2026-12-31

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
| 5. Two-step authentication | Missing | No OTP or second verification factor |
| 6. Key management | Partial | Local key generation and environment-based storage exist; distribution and rotation do not |
| 7. User and post/profile operations | Partial | Reviews support create/view/update; profile editing is absent |
| 8. Encrypted critical data storage | Partial | Selected user fields are encrypted; passwords and other application records are not |
| 9. Message authentication codes | Missing | No HMAC or CBC-MAC integrity verification |
| 10. Exclusive asymmetric encryption | Partial (academic) | Custom textbook RSA exists for selected user fields; no ECC or secure RSA padding |
| 11. Role-based access control | Implemented | Separate admin, librarian, and member permissions |
| 12. Secure session management | Partial | JWT sessions and protected cookies exist; custom hijacking controls remain absent |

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
- Defaults to 30 days (2,592,000 seconds).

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

Status: Missing

Authentication accepts only email and password. No TOTP, email, SMS, backup code, or other second factor is implemented.

### 6. Key management

Status: Missing

`scripts/generate-rsa-keys.ts` generates keys, and environment variables keep the private exponent out of the database and source control. Key distribution, rotation, revocation, and a managed key lifecycle are absent.

Relevant files:

- `scripts/generate-rsa-keys.ts`
- `.env.example`
- `src/lib/user-encryption.ts`

### 7. Create, view, and edit posts and profiles

Status: Partial

- Book reviews support create, view, edit, and delete operations.
- The review implementation is in `src/app/(app)/books/[id]/review-form.tsx` and `src/lib/actions/misc.ts`.
- A dedicated account/profile editing module is missing.
- There is no general text-post model.

### 8. Encrypted critical data storage

Status: Partial

User information and application records are stored in Supabase Postgres in application fields. User email, name, and image are encrypted at rest, but passwords and other application records are not application-level encrypted. This does not satisfy the requirement to protect all critical data.

Relevant files:

- `src/lib/db/client.ts`
- `src/lib/db/schema.ts`

### 9. Message authentication codes

Status: Missing

No HMAC, CBC-MAC, digital signature, or persisted integrity tag implementation exists.

### 10. Exclusive asymmetric encryption

Status: Partial (academic)

Custom textbook RSA arithmetic is implemented without an imported encryption library and protects selected user fields. It has no secure padding, and ECC is not implemented. The deterministic, malleable ciphertext is not production-secure.

Relevant files:

- `src/lib/user-encryption.ts`
- `scripts/generate-rsa-keys.ts`
- `tests/user-encryption.test.ts`

### 11. Role-based access control

Status: Implemented

- Roles: admin, librarian, and member.
- Permission definitions: `src/lib/permissions.ts`
- Server authorization: `src/lib/session.ts`
- Role-sensitive actions: `src/lib/actions/misc.ts`, `src/lib/actions/library.ts`, `src/lib/actions/books.ts`, `src/lib/actions/loans.ts`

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

## Configuration

Set the following debug-only environment variable when a shorter session is needed:

```env
DEBUG_SESSION_TIMEOUT_SECONDS=60
```

Invalid, zero, negative, or non-integer values fall back to the default of 2,592,000 seconds.

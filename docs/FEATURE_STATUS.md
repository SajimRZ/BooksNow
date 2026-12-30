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
| 1. Login and registration | Implemented | Email/password registration and login, plus JWT session handling |
| 2. Registration data encryption | Missing | Registration fields are stored as plain text |
| 3. Password hashing and salting | Missing | Passwords are currently stored and compared directly |
| 5. Two-step authentication | Missing | No OTP or second verification factor |
| 6. Key management | Missing | No key lifecycle module |
| 7. User and post/profile operations | Partial | Reviews support create/view/update; profile editing is absent |
| 8. Encrypted critical data storage | Missing | Database data is not application-level encrypted |
| 9. Message authentication codes | Missing | No HMAC or CBC-MAC integrity verification |
| 10. Exclusive asymmetric encryption | Missing | No RSA or ECC implementation |
| 11. Role-based access control | Implemented | Separate admin, librarian, and member permissions |
| 12. Secure session management | Partial | JWT sessions and protected cookies exist; custom hijacking controls remain absent |

## Feature details

### 1. Login and registration

Status: Implemented

- Registration UI: `src/app/signup/signup-card.tsx`
- Login UI: `src/app/login/login-card.tsx`
- Registration and sign-in actions: `src/lib/actions/auth.ts`
- Credential provider and JWT configuration: `src/auth.ts`
- JWT timeout helpers: `src/lib/auth-session.ts`
- Debug timeout tests: `tests/auth-session.test.ts`

Session behavior:

- Uses Auth.js with the JWT strategy.
- Sets `iat` and `exp` claims when a user signs in.
- Rejects expired JWTs in the JWT callback.
- Uses `DEBUG_SESSION_TIMEOUT_SECONDS` to override the timeout for debugging.
- Defaults to 30 days (2,592,000 seconds).

Changed files:

- `src/auth.ts`
- `src/lib/auth-session.ts` - added
- `tests/auth-session.test.ts` - added
- `.env`
- `README.md`

### 2. Registration data encryption

Status: Missing

Registration currently stores name and email directly. No custom encryption/decryption module exists.

### 3. Password hashing and salting

Status: Missing

The password field is stored directly and compared with the login input.

Relevant files:

- `src/lib/actions/auth.ts`
- `src/auth.ts`
- `src/lib/db/schema.ts`

### 5. Two-step authentication

Status: Missing

Authentication accepts only email and password. No TOTP, email, SMS, backup code, or other second factor is implemented.

### 6. Key management

Status: Missing

No key generation, distribution, secure storage, rotation, or revocation module exists.

### 7. Create, view, and edit posts and profiles

Status: Partial

- Book reviews support create, view, edit, and delete operations.
- The review implementation is in `src/app/(app)/books/[id]/review-form.tsx` and `src/lib/actions/misc.ts`.
- A dedicated account/profile editing module is missing.
- There is no general text-post model.

### 8. Encrypted critical data storage

Status: Missing

User information and application records are stored in MongoDB in plain application fields. No field-level or record-level encryption exists.

Relevant files:

- `src/lib/db/client.ts`
- `src/lib/db/schema.ts`

### 9. Message authentication codes

Status: Missing

No HMAC, CBC-MAC, digital signature, or persisted integrity tag implementation exists.

### 10. Exclusive asymmetric encryption

Status: Missing

No RSA or ECC implementation exists. This requirement is currently not satisfied.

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

# Apple Private Relay — secure account recovery and relinking design

**Status:** Implemented and locally verified (2026-12-28). The isolated legacy browser recovery path passed end-to-end against the staging backend on 2026-12-29 (canonical ID matched, wallet points/profile preserved, replay blocked, temporary test data removed; see `docs/MIGRATION-PLAN.md` §9.7). No recovery codes have been issued to real users, no real customer identities have been linked, and no migration/deploy/OTA has run. Real Apple Private Relay sign-in/claim still needs an isolated Apple test account and a response to the Clerk support request. Requires owner approval before execution.

## 1. Why automatic relinking does not work

- Development Apple sign-in uses Clerk Shared credentials; Production uses our custom Services ID `com.alcatrazdev.tunisiskaservices.web` (Team `8436MWNDM3`).
- Apple issues a different Hide My Email (`@privaterelay.appleid.com`) address and a different Apple provider user ID per service/team. The same Apple ID therefore presents a different verified email and a different provider account in Production.
- Clerk does not copy social external accounts in a migration. Clerk links a social sign-in to an imported user only through a matching **verified email**. The 13 Development Apple Hide My Email users will not match; signing in to Production Apple will create a new Production Clerk user rather than link to the imported record carrying the old canonical ID in `external_id`.
- Apple's `transfer_sub` / 60-day user-transfer mechanism applies only after an Apple app transfer between developer teams. No app transfer applies here, so it must not be used. We must not assume access to Clerk's shared Apple credentials.

## 2. Goals and non-goals

**Goals**

- Preserve each imported user's canonical application ID (the old Development Clerk ID stored as Production `external_id`) and all associated Sanity data (profile, points, referrals, orders, friend requests, notification history, push tokens, admin flags).
- Prove ownership of **both** identities before linking:
  1. the existing Development identity; and
  2. the new Production identity created by Production Sign in with Apple.
- Prevent account takeover, accidental merging, duplicate profiles, and privilege escalation (especially admin accounts).

**Non-goals / prohibited actions**

- Do not match accounts by display name, username, unverified email, private-relay email, or any client-supplied user ID.
- Do not delete, merge, or overwrite existing Clerk users or Sanity documents.
- Do not modify or relink the existing `Haythem Dhahri` Production or Development accounts without explicit owner authorization.
- Do not start the real migration or publish OTA until this flow (or a Clerk-supported alternative) is approved.

## 3. Overview

The affected population is the **13 Development users whose Apple account uses Hide My Email** (24 Apple users minus the 11 with regular verified email addresses). Regular-email Apple users and all 56 Google users link normally through Clerk's verified-email flow; password-only users keep their passwords.

The recovery flow uses a **one-time recovery code bound to the old canonical ID** before cutover, and a **server-side identity link** after the user proves the new Production session:

```
Development session (before cutover)
        │  authenticated
        ▼
Server issues high-entropy recovery code
(stores SHA-256 hash + old canonical ID; shows code once to user)
        │
        ▼
Production migration imports user with external_id = old canonical ID
        │
        ▼
User signs in with Apple on Production → new Clerk user P (new relay email/provider ID)
        │  verified Production session for P
        ▼
POST /api/recovery/claim { recoveryCode }   (no target user ID from client)
        │
        ├─ verify: P is verified, unlinked, no non-empty data
        ├─ verify: code hash active, unused, unexpired; binds to old canonical C
        ├─ verify: imported Production user exists with externalId = C
        ├─ verify: C not already linked to another Production user
        ├─ admin/privileged account → require extra owner/admin approval
        ▼
Atomic transaction: consume code + create one-to-one identity link P ↔ C
        │
        ▼
resolveAuthContext(P) → canonical C; all reads/writes use C; existing data preserved
```

If Clerk can link the Production Apple external account to the imported user directly (see support request), use that supported path instead of the app-level mapping.

## 4. Pre-cutover: issuing recovery codes

- During the cutover window, while the Development instance still accepts the user's current session, the authenticated app/backend offers a one-time **"Save your recovery code"** step for the 13 affected accounts.
- The code is generated server-side with at least 128 bits of cryptographic entropy (e.g., 26+ Base32 characters) and is bound only to the authenticated Development canonical user ID.
- The server stores only a SHA-256 hash (or HMAC with a server secret) in a dedicated Sanity/backend collection, with: `codeHash`, `canonicalId` (old Dev ID), `issuedToClerkId`, `createdAt`, `expiresAt` (recommend 30–90 days), `usedAt`, `attemptCount`, `issuedBy`. Never log or store the plaintext code.
- The plaintext code is displayed once in the authenticated app with guidance to store it securely. Delivery to a private-relay email is not available outside the Development Apple service, so the code must come from the authenticated session or owner-assisted support. Do not send the code by unverified email or include it in notifications.
- Only one active code per canonical ID. Reissue revokes the previous code. Codes are bound to the old identity and cannot be transferred.
- For users who do not save a code before cutover, use the manual fallback in §7; do not auto-match by email/name.

## 5. Post-cutover: claiming and linking

### 5.1 Entry point

- After Production sign-in with Apple, an unlinked Production user can select **"Recover my existing account"** and enter the recovery code.
- The request carries only the Clerk session bearer token and the recovery code. The client never sends a canonical ID, old Clerk ID, email, or name to select the target account.

### 5.2 Server-side validation

The server (`resolveAuthContext` + `POST /api/recovery/claim`) must:

1. Verify the Production session token and derive the Production Clerk user ID `P` from the token. Reject if unauthenticated or invalid.
2. Confirm `P` is not already linked to a canonical ID and has no non-empty application data (new account created by Production Apple sign-in must be empty). If it has data, stop and route to manual review; never merge two data-bearing accounts.
3. Validate the recovery code using a constant-time hash comparison. It must exist, be unused, unexpired, and within the attempt limit. The lookup returns the old canonical ID `C` from the stored record only.
4. Confirm the Production instance contains an imported user with `external_id = C` (created by `clerk migrate import`), and that `C` has not already been linked/claimed by another Production user.
5. Confirm no conflict: `P` has no link; `C` has no active Production link; the imported user is not a different person's record (no email/name matching is used).
6. If `C` is an admin/privileged account, require an additional owner/admin approval step or existing verified password/OTP reverification before linking; never allow silent admin recovery with only a code.
7. Apply rate limits per IP, per Production user, and per code; lock after repeated failures; record security audit events without logging the code.

### 5.3 Atomic link write

In one transaction (or deterministic `createIfNotExists` pair with rollback on conflict):

- Consume the recovery code (`usedAt`, `usedByProductionId = P`).
- Create link document keyed by `P`: `{ clerkProdId: P, canonicalId: C, method: "apple_private_relay_recovery", recoveryCodeId, linkedAt }`.
- Create uniqueness guard keyed by `C`: `{ canonicalId: C, clerkProdId: P }`, so a second Production user cannot claim `C`.
- Record an audit entry with actor, timestamps, code record ID, and result. No account is deleted or merged.

If any check or write conflicts, make no change and return a generic error. Do not reveal whether an email/name/code exists.

### 5.4 Canonical resolution after linking

- Extend `resolveAuthContext` to resolve canonical ID in this order:
  1. verified identity link for the Production Clerk user `P` (returns canonical `C`);
  2. `externalId` (for imported users; already the Development canonical ID);
  3. Clerk user ID `P` (new unaffected users).
- All existing server endpoints already use `req.auth.canonicalUserId`; they continue to read and write the preserved Sanity `users` document for `C`.
- Client `getCanonicalUserId(user)` continues to use `externalId || id`; after link, the backend is authoritative for canonical resolution. Any pre-link empty Sanity document created for `P` by a generic bootstrap is left archived/unlinked (not merged into `C`, not deleted without approval). Optionally, `POST /api/users/ensure` should skip creating a profile while the user is in a pending recovery state.
- If Clerk support provides a native external-account link (attaching the Production Apple account to the imported user), prefer that and keep the same canonical-ID guarantee. The app-level link remains the fallback only if Clerk has no supported API.

## 6. Security invariants

| Risk | Control |
|---|---|
| Account takeover by guessing | 128+ bit code, hashed at rest, constant-time compare, rate limit + lockout, audit log |
| Takeover via profile data | No matching by name, unverified email, relay email, or client-supplied ID |
| Cross-account claim | Client cannot choose target ID; code record binds old canonical ID; Production session binds new user |
| Double claim / collision | One-to-one transaction with uniqueness guard on both `P` and `C`; conflict rejects |
| Accidental data merge | Require new Production user to have no non-empty data before link; never merge or delete existing data |
| Admin escalation | Privileged accounts require owner/admin approval or strong re-verification |
| Replay | One-time consumption; code expiry; reissue revokes old code |
| Code leakage | Shown once in authenticated session; never in logs, analytics, push, or unverified email |

## 7. Manual fallback and owner-controlled accounts

- If a user lost or did not receive a recovery code before cutover, support must not auto-match by name/email. The owner/admin can verify control of the Production Apple account and ask for evidence already tied to the old account (e.g., order references or profile details provided by the authenticated user), then issue a replacement code through an audited admin action with second-person/owner approval.
- **`Haythem Dhahri` accounts:** preserve both the Production account `user_3O7MmifhNysbNY9SWrWZRZT0ump` and the Development account `user_3DMiZghOWrSuQa1JevGjCHjgxb4` (plus its Sanity documents and older duplicate records). Do not delete, merge, or relink them. Use them for controlled validation only with explicit owner authorization; any relinking is an explicit owner decision.
- The 3 existing Production users (`user_3O7Re30OklwsOmqLlh4bR0Qau1k`, the Auth Test user, and `Haythem Dhahri`) remain untouched and are not part of the 100-user import.

## 8. Implemented recovery flow (2026-12-28)

### 8.1 Server routes and storage

- `POST /api/recovery/code/issue` (Development session only) creates a 32-character grouped one-time code, stores only its HMAC hash in `recoveryCode-*` with a 90-day expiry, and blocks protected/admin accounts. Reissue replaces the prior code.
- `POST /api/recovery/code/claim` (Production session only) validates the code, expiry, attempt limit, one-to-one guards, imported Production user with `external_id = C`, and that the Production user has no meaningful data. One transaction consumes the code, creates `authIdentity-production-<P>` and `identityGuard-<C>`, updates Production `publicMetadata.canonicalUserId = C`, and ensures the canonical Sanity profile.
- **Users who never opened the app before migration:** `POST /api/recovery/legacy/start` binds a 15-minute state to the Production user and returns `/recovery/legacy?state=...`. That page loads ClerkJS for the Development instance; the user signs into the old Development account in the browser. `POST /api/recovery/legacy/verify` verifies the Development token with the strict Development issuer and creates a one-time `completionCode` (15 minutes), returned with a deep link `tunisiska-mega-service:///recovery-complete?token=...`. `POST /api/recovery/legacy/complete` requires the **same** Production session that started the flow and the completion code; then it links `P ↔ C` as above. A shared browser link alone cannot link an attacker's Production account.
- `GET /api/recovery/status` reports whether the current session is linked and its canonical ID.
- Recovery documents are server-only Sanity types (`recoveryCode`, `recoveryState`, `recoveryAudit`, `authIdentity`, `identityGuard`); the gateway rejects all client mutations to them, including admins.
- Linked Production sessions resolve `canonicalUserId` to `C`; the client `getCanonicalUserId` also prefers `externalId`, then `publicMetadata.canonicalUserId`, then `id`.

### 8.2 Required environment (Production backend)

- `CLERK_PROD_SECRET_KEY` (or `CLERK_SECRET_KEY` with `sk_live_`), `CLERK_DEV_SECRET_KEY` (explicit `sk_test_`; do not rely on `EXPO_PUBLIC_*` in production).
- `CLERK_DEV_PUBLISHABLE_KEY` (`pk_test_...`; required for the legacy recovery page). The page now accepts only a `pk_test_` key and rejects a `pk_live_` fallback.
- Optional issuer/JWT overrides: `CLERK_DEV_ISSUER`, `CLERK_PROD_ISSUER`, `CLERK_DEV_JWT_KEY`, `CLERK_PROD_JWT_KEY`, `CLERK_DEV_AUTHORIZED_PARTIES`, `CLERK_PROD_AUTHORIZED_PARTIES`.
- `RECOVERY_CODE_PEPPER` (high-entropy secret; required for code hashing).
- Webhooks: `CLERK_DEV_WEBHOOK_SIGNING_SECRET` at `/api/webhooks/clerk/development`, `CLERK_PROD_WEBHOOK_SIGNING_SECRET` at `/api/webhooks/clerk/production`; legacy `/api/webhooks/clerk` uses `CLERK_WEBHOOK_SIGNING_SECRET` and `CLERK_WEBHOOK_INSTANCE` (default production).
- Protected IDs default to Development `user_3DMiZghOWrSuQa1JevGjCHjgxb4` and Production `user_3O7MmifhNysbNY9SWrWZRZT0ump`; override with `RECOVERY_PROTECTED_CANONICAL_IDS` / `RECOVERY_PROTECTED_PRODUCTION_IDS`.

### 8.3 Tested locally (2026-12-28)

- 51/51 local checks passed: strict per-issuer verification (cross-issuer/signature rejected), code issue/claim success/replay/wrong-role, legacy page/key/verify/Production-session binding/completion/replay, profile ensure idempotency, wallet/daily reward/refund/spend/transfer, self points update and cross-user denial, referrals, gateway takeover denial, admin export gate, signed Production webhook and cross-secret/bad-signature rejection.
- All temporary Production Clerk users (6) and recovery/test Sanity documents were removed; Production remained at 3 users, Sanity users at 90, and no recovery test records remained. Two pre-existing Development test profiles that the test touched were restored from the pre-test snapshot/backup.
- **Not yet tested:** real browser sign-in on `/recovery/legacy` with an actual Development Google/Apple account; real Production Apple private-relay sign-in; protected owner account recovery. Those require owner-assisted manual tests before cutover.

## 9. Relationship to the 100-user migration

| Group | Count | Strategy |
|---|---:|---|
| Password-enabled users | 25 | Credentials migrate; sign in with existing password; canonical ID via `external_id`; OAuth can be linked later |
| Google users | 56 | Sign in with Google; Clerk links by matching verified email; canonical ID via `external_id` |
| Apple regular-email users | 11 | Sign in with Apple; Clerk links by matching verified email; canonical ID via `external_id` |
| Apple Hide My Email users | 13 | Cannot relink by email (new relay email/provider ID); issue recovery code before cutover, use code claim or the no-app legacy browser path; all are protected by keeping Development alive until recovery is complete |
| Existing Production users | 3 | Preserve unchanged; not in source CSV; do not merge. `Haythem Dhahri` Production Apple account conflicts with the imported Development Haythem account and needs owner-assisted linking |

### 9.1 At-risk users (could still lose access)

Full confidential list with IDs/emails: `~/.tunisiska-secure-backups/metadata/at-risk-users-2026-12-28.json` (mode 600).

- **13 private-relay-only Apple accounts** (no password, no Google fallback): Narjes Soumer (`user_3GMqaa...`), Ahlem Trabelsi (`user_3F4tt...`), lazzaro ghoul (`user_3EsLX...`), Rayen Bel haj hassen (`user_3Ery8...`), Faycal Baafou (`user_3ErHS...`), Sameer Ismael (`user_3EnB...`), Masmoudi hedi (`user_3Dto...`), Isra Hamida (`user_3Drd...`), Dhafer Dhafer (`user_3Drat...`), Ahmad Kojuli (`user_3Draj...`), Jamel Dhahri (`user_3DjA...`), Haythem Dhahri (`user_3DMi...`), and unnamed `user_3DIT...`. They lose access if they cannot complete code claim or legacy browser proof while the Development instance is alive, or if owner-assisted recovery is not completed.
- **Haythem Dhahri:** protected Development Apple private-relay `user_3DMi...`; existing Production Apple `user_3O7Mm...`; and admin `user_339...` (Google+password). Automated recovery is blocked for the protected/admin accounts; Production Apple sign-in may land on the existing Production account instead of the imported canonical account.
- **Admin accounts:** `user_339...`, `user_39Ln...`, `user_34Q5...` are blocked from automated recovery; normal Google/password sign-in is unaffected, but linking needs owner assistance.
- Not an access-loss group: 16 Clerk users without Sanity docs (missing profile is created by `/api/users/ensure`); 5 orphan Sanity docs (data hygiene).

After importing all 100 source users, Production will contain **103 users** (100 imported + 3 existing). Dry-run currently reports 100/100 to import with no warnings. Start the real import only after owner approval and after the Apple recovery approach is approved.

# v1.0.8 Hotfix — Identity Reconciliation (prepared, not executed)

**Status:** 2026-12-31. Canonical profile selection hotfix implemented, deployed and verified. No duplicate account (including `HiUjQBQ9ExUpexm6nDarBy`) was deleted or merged. The only Production identity metadata writes were the approved `canonicalDocId` backfills on the admin and protected links; no customer wallet/order/referral data changed.

## 1. Verified read-only audit (2026-12-31)

Sanity `production` snapshot (verified backup):

| Item | Value |
| --- | --- |
| Backup file | `~/.tunisiska-secure-backups/sanity/2026-12-31/sanity-production-export-2026-12-31.ndjson` |
| Permissions | directory `700`, files `600`, outside Git |
| Size / lines | 180,023 bytes / 184 documents |
| SHA-256 | `7aea3fadf0ab0def07334f8ba6bcee8d51b62cd7801732026b5b72addff8dce5` |
| Verification | `shasum -a 256 -c` → `OK` |
| Documents | 96 `users`, 5 `shippingOrder`, 2 `taxiOrder`, 1 `moveCleaningOrder`, 6 `friendRequest`, 7 `notificationHistory` |
| Identity state | `authIdentity` 0, `identityGuard` 0, `recoveryAudit` 0, `recoveryCode` 0, `recoveryState` 0, `clerkProdId` mapped docs 0 |

Conclusion: the 100-user Clerk Production import was never executed. Production sign-in created new Sanity documents instead of reusing original Development documents.

Clerk Development read-only export (2026-12-28): 100 users; 85 mapped to Sanity users; 13 Apple Private Relay users, all with verified primary email; 0 Development users with unverified primary email; 5 legacy Sanity `clerkId` values not present in the Development export.

Clerk Production read-only audit: **completed 2026-12-31** using the owner-supplied Production key stored outside Git in `~/.tunisiska-secure-backups/clerk/production.env` (mode `600`, value never printed or placed in a bundle). Production export saved to `~/.tunisiska-secure-backups/clerk/2026-12-31/production-clerk-export-2026-12-31.json` (mode `600`).

- Production users: **8**. Users with `external_id`: **0**. Users with `publicMetadata.canonicalUserId`: **0**. `authIdentity` / `identityGuard` / `recoveryAudit`: still **0**. All 8 users have verified primary email.
- No Production user was imported. No Production identity is linked yet.
- Production classifications:
  - `user_3OAZLx7zGMerENRGXTkBVR2o70d` — administrator; verified non-relay email matches original `Eiw57G9wlN7pMt4O6fAflh`, old duplicate `HiUjQBQ9ExUpexm6nDarBy`, and Production duplicates. Owner-assisted link required.
  - `user_3O7MmifhNysbNY9SWrWZRZT0ump` — protected Apple Private Relay; verified relay email matches only its new Production document; relay email differs from original Development relay email (expected for Apple Hide My Email). Owner-assisted link required.
  - `user_3O8jVl0PyTkjee6X5bR69uip8G8` — returning ordinary user; verified non-relay email matches original `6tPnkrpFCc1QvMkh69GA9v` (Created 2025-10-16, 0 points, 0 transactions/referrals/orders) and Development Clerk user `user_349ykzwoi6EsEh49H5VQ9d5D10S` (exists, verified primary email matches). New empty document `uOWgZKj7ruew4cwOS4ZldN` is the misplaced duplicate (0 data). New backend verified-email resolution is eligible to auto-link this user to `6tPn...` on next sign-in and mark `uOWgZ...` as placeholder; no manual write executed.
  - `user_3OCqsGygrk1QxQkT7iWFRBhNpvZ` — genuine new Production user; verified non-relay email, own document only, 0 data, no duplicate.
  - `user_3O9eneHwkJteD4NRMMQAHdTCXa8` — App Reviewer; public metadata `appReview`; own document only; 8,000 points, 1 transaction, 2 review orders. No duplicate.
  - `user_3O8rZjvT23wmFBinHG1WI6ZDIfR` — verified non-relay Production user with **no Sanity profile** and no email match to any Sanity user; not in Development Clerk; owns 2 orders. Likely a genuine new Production user who placed orders before profile creation. Preserve both orders; new `/api/users/ensure` will create deterministic profile `users-user_3O8r...` on next sign-in (not executed).
  - `user_3O7Re30OklwsOmqLlh4bR0Qau1k`, `user_3O7MoYK0fc9P2aN6enmaygbAlAe` — pre-existing Production users (created 2026-12-28), verified non-relay email, no Sanity match, no orders/friends/notifications. Preserve; no action.
- Cross-check: no Production user has `external_id`; no Production document contains `canonicalUserId`; no customer profile or order was modified.

### 1.1 Production Clerk key handling

- Owner created temporary Production secret key and saved it with `~/.tunisiska-secure-backups/bin/store-clerk-prod-key.sh` (hidden input, mode `600`, value not printed).
- Agent used the key only in process environment for read-only audit and dry-runs. The key is absent from Git, docs, logs and client bundles.
- After all approved reconciliation work is complete, delete the temporary key in the Clerk dashboard and remove `~/.tunisiska-secure-backups/clerk/production.env`.

Independent ownership checks completed 2026-12-31:
- Admin: Production `user_3OAZLx7zGMerENRGXTkBVR2o70d` has verified non-relay primary email equal to original Sanity `Eiw57G9wlN7pMt4O6fAflh` and Development Clerk user `user_339AovfMXj9PKXi5FKBxwke9HSE` (exists, primary email verified, email matches Sanity, no `external_id`, no public metadata). Production user is not in Development Clerk (expected).
- Protected account: Development Clerk user `user_3DMiZghOWrSuQa1JevGjCHjgxb4` exists, primary email verified, relay email matches original Sanity `CmWlKGmeS5Z9rLVB5ynApT`, no `external_id`, no public metadata. Production `user_3O7MmifhNysbNY9SWrWZRZT0ump` exists with verified relay email; its relay email differs from the old relay address (expected for Apple Hide My Email), so it cannot be matched by email. Ownership requires owner confirmation of control of both accounts before `--confirm`.
- Owner must confirm control of both Production Clerk accounts out of band (sign in on the Production app or dashboard) before any `--confirm`.

## 2. Affected accounts

### 2.1 Original administrator account (recovery prepared, not executed)

| Role | Sanity document | Dev Clerk ID | Admin | Points | Other data |
| --- | --- | --- | --- | --- | --- |
| **Original canonical** | `Eiw57G9wlN7pMt4O6fAflh` (created 2025-09-24) | `user_339AovfMXj9PKXi5FKBxwke9HSE` | `true` | 220 | Original history; preserve unchanged |
| Old duplicate, same Dev ID | `HiUjQBQ9ExUpexm6nDarBy` | `user_339AovfMXj9PKXi5FKBxwke9HSE` | `false` | 0 | 0 orders/referrals/friends/notifications |
| New Production duplicate | `S4wZiXFR988H3MV44kTTFA` | `user_3OAZLx7zGMerENRGXTkBVR2o70d` | `true` | 0 | 0 transactions, orders, referrals, friends, notifications |
| New Production duplicate | `users-user_3OAZLx7zGMerENRGXTkBVR2o70d` | `user_3OAZLx7zGMerENRGXTkBVR2o70d` | `true` | 0 | 0 transactions, orders, referrals, friends, notifications |

Recovery must keep `Eiw57G9wlN7pMt4O6fAflh` as the canonical profile (permissions, 220 points and history stay in place), link Production `user_3OAZLx7zGMerENRGXTkBVR2o70d` to it, and mark the two new Production documents as linked placeholders. No data merge or deletion.

Prepared dry-run command (requires a real `CLERK_PROD_SECRET_KEY`; blocked today):

```bash
node --env-file=<secure-production-env> scripts/migration/owner-assisted-recovery.mjs \
  --production-user-id user_3OAZLx7zGMerENRGXTkBVR2o70d \
  --canonical-id user_339AovfMXj9PKXi5FKBxwke9HSE \
  --canonical-doc-id Eiw57G9wlN7pMt4O6fAflh \
  --existing-production-link \
  --allow-admin \
  --allow-production-placeholder-admin \
  --owner-verified-identity
```

The script now refuses when multiple documents carry the canonical ID unless `--canonical-doc-id` names the original document. After dry-run review, add `--confirm` only with explicit owner approval.

### 2.2 Protected Apple Private Relay account (recovery prepared, not executed)

| Role | Sanity document | Clerk ID | Details |
| --- | --- | --- | --- |
| **Original canonical** | `CmWlKGmeS5Z9rLVB5ynApT` (created 2026-05-06) | `user_3DMiZghOWrSuQa1JevGjCHjgxb4` | Apple Private Relay; protected ID; non-admin; 0 points |
| Old duplicate | `lORbk22h9uTKQBab4nnvzp` | — | 0 points; 0 related data |
| Old duplicate | `lORbk22h9uTKQBab4noEWD` | — | 0 points; 0 related data |
| Old duplicate | `wvZEq4KyI7dFRvAS6JMJ4i` | — | 0 points; 0 related data |
| New Production duplicate | `users-user_3O7MmifhNysbNY9SWrWZRZT0ump` | `user_3O7MmifhNysbNY9SWrWZRZT0ump` | Apple Private Relay; non-admin; 0 points; 0 related data |

Prepared dry-run command (blocked by the same Clerk Production key; owner verification required):

```bash
node --env-file=<secure-production-env> scripts/migration/owner-assisted-recovery.mjs \
  --production-user-id user_3O7MmifhNysbNY9SWrWZRZT0ump \
  --canonical-id user_3DMiZghOWrSuQa1JevGjCHjgxb4 \
  --canonical-doc-id CmWlKGmeS5Z9rLVB5ynApT \
  --existing-production-link \
  --owner-verified-identity
```

### 2.3 Other new Production documents (since 2026-12-29) and order references

- `users-user_3O9eneHwkJteD4NRMMQAHdTCXa8` — App Reviewer; non-admin; 8,000 points; 1 transaction; 2 review orders (`appReviewShippingOrder-...` pending, `appReviewTaxiOrder-...` confirmed). No duplicate found; keep unchanged.
- `users-user_3OCqsGygrk1QxQkT7iWFRBhNpvZ` — genuine new Production user; verified non-relay email; non-admin; 0 points; 0 related data; no duplicate found.
- `uOWgZKj7ruew4cwOS4ZldN` — `clerkId` `user_3O8jVl0PyTkjee6X5bR69uip8G8`; non-admin; 0 points; 0 email; 0 related data. Production user email matches old Sanity `6tPnkrpFCc1QvMkh69GA9v` and verified Development user; classified as returning user eligible for automatic verified-email link on next sign-in; `uOWgZ` becomes placeholder. No write executed.
- `user_3O8rZjvT23wmFBinHG1WI6ZDIfR` — **no Sanity user profile**; verified non-relay Production email; no email match to any Sanity user; not present in Development Clerk; owns 2 orders created 2026-12-29 (`Mj9vCOyaZbDozZhOkm2hyc` shipping, cancelled; `qFCgBnshgRoLEqQq5pnFpK` moveCleaning, pending). Classified as likely genuine new Production user; preserve both orders; new deterministic profile is created on next sign-in after backend deploy (not executed).
- Two other shipping orders created 2026-12-29 belong to existing profile `3zZlegloLcNl8o3NC3Z21x` (`user_3N12lAdhMLm8V8UD6NXXI9R7UmC`); unchanged.
- No non-user document references any duplicate document or any new Production document (`refs_to_new_docs = 0`).
- Duplicate-email groups: 2 (extra docs 5). Duplicate Clerk-ID groups: 2 (extra docs 2).

## 3. Identity and authorization rules in the hotfix (not deployed)

- Resolution order: verified identity link → imported `external_id` → existing `clerkProdId` mapping → verified-email match for ordinary Production accounts → genuine new user.
- Verified-email matching requires: Production primary email verified, not relay; exactly one legacy Sanity document with one canonical Clerk ID; no admin/protected/other-link flag; legacy Development Clerk user exists with verified primary email equal to the Production email. Otherwise `owner_assisted_required`; no link or profile write.
- Apple `@privaterelay.appleid.com`: default `recovery_required` (no silent profile). A genuine new relay user must explicitly confirm via `/api/users/ensure` `{ newRelayAccount: true }`, which creates one profile with `relayNewConfirmed: true`.
- Admin authority comes only from Sanity `users.isAdmin` on non-placeholder documents; blocked identities (`owner_assisted_required`, `recovery_required`) get `isAdmin = false`.
- Profile creation is idempotent and serialized, uses deterministic IDs and `createIfNotExists`; duplicate capability removed from client/webhook helpers.
- Automated email matching never auto-links admin, protected, ambiguous (multiple legacy docs/IDs) or unverified identities.

## 4. Owner-assisted runbook

1. ~~Supply Clerk Production read-only access~~ — completed; key saved securely and Production export created.
2. ~~Re-run read-only audit~~ — completed (Section 1).
3. Backup verified: Sanity 2026-12-31 checksum OK; Clerk Development export 2026-12-28; Clerk Production export 2026-12-31 mode 600.
4. **Dry-runs completed (no writes):**
   - Admin `--canonical-doc-id Eiw57G9wlN7pMt4O6fAflh`: `ok: true`, mode `dry-run`, `canonicalProfileCount: 2`, `canonicalIsAdmin: true`, `productionProfileDocCount: 2`, `writesPerformed: false`.
   - Protected relay `--canonical-doc-id CmWlKGmeS5Z9rLVB5ynApT`: `ok: true`, mode `dry-run`, `canonicalProfileCount: 1`, `canonicalIsAdmin: false`, `productionProfileDocCount: 1`, `writesPerformed: false`.
5. With explicit owner approval and owner out-of-band confirmation of control of both Production accounts, add `--confirm` for the intended account only. The script creates one `authIdentity`, one `identityGuard`, one `recoveryAudit`, sets `clerkProdId` on the explicit original document, marks Production placeholders with `recoveryPlaceholder: true`, and syncs `publicMetadata.canonicalUserId` (best effort).
6. Verify on a real device: original Sanity document ID, `isAdmin`, 220 points/history, admin controls, and the protected account's relay recovery.
7. Keep duplicate documents. Deletion/archival requires separate owner approval and a fresh verified backup. Never merge two accounts that both hold application data.

## 5. Security test evidence (2026-12-31)

- `scripts/security/test-identity-resolution.mjs`: 18/18 passed.
- `scripts/security/test-sanity-read-policy.mjs`: 15/15 passed.
- Local API fixture tests: unauthenticated `/api/auth/session`, `/api/recovery/status`, `/sanity/export`, `/api/users/ensure` → 401; ordinary user other-user points mutations → 403; `/sanity/export` → 403; admin gateway mutation → 403; gateway users-all read → 403; `/api/users/ensure` existing user → same single document.
- Admin read-only fixture on local server (temporary Development Clerk session, revoked): `/api/auth/session` → 200 `isAdmin: true`; gateway users count read → 200; `/sanity/export` → 200. No Sanity writes.
- Android actual 1.0.8 native binary (versionCode 23, versionName 1.0.8) with candidate JS: signed-out and signed-in Account Recovery screen stable (no spinner/flashing); non-admin deep links to admin route redirect to "Your Profile"; Help & Support has no admin edit controls; Profile shows original "Tester" profile; Wallet shows 10.00 SEK and 100 points with 4 transactions; Referrals shows total points 100. Tested against staging backend because production app blocks cleartext HTTP local server.
- iOS simulator (preview native app with candidate JS, local backend `http://localhost:3100`): signed in with the isolated test account using Maestro UI automation. Signed-in Account Recovery loaded "Save a recovery code" and stayed stable after 4 more seconds (no spinner/flashing; one `GET /api/recovery/status`). Profile showed original "Tester" / "Standard Member" with no admin entries. Deep links `/profile/admin-users` and `/profile/admin-help-support` redirected to "Your Profile". Help & Support showed only normal support items with no admin controls. Wallet showed 10.00 SEK, 100 points and 4 transactions. Referrals showed 100 total points. Sign out showed confirmation, reset to onboarding, and signed-out Account Recovery showed a stable "Sign in first" screen. Signed-out Account Recovery also opened directly before sign-in with no flashing.
- Vercel Preview `https://tunisiska-services-4jhb7132k-alcatrazdevs-projects.vercel.app` (`dpl_FF6xwa8aVEnEcgu2ySodYMpUmvMY`, target `preview`, Vercel Authentication protected): health 200; anonymous session/recovery/export/ensure 401. Isolated Development test account: `/api/auth/session` 200 `isAdmin:false`; `/api/recovery/status` 200; `/api/users/ensure` 200 same single existing profile; other-user points mutations 403 (two variants); `/sanity/export` 403; gateway users-all read 403; gateway mutation 403. Temporary Development admin fixture (session revoked after): `/api/auth/session` 200 `isAdmin:true`; gateway count read 200; `/sanity/export` 200; server-only `authIdentity` mutation 403. Preview-only copies of the Development Clerk secret and Sanity token were added to Vercel Preview for the test and removed after the test; Production secrets were not changed. No new-user write test was run against production Sanity; idempotent new-user creation is covered by fixture test 17 (18/18). A single isolated `helpSupport` test document (`policy-test-no-write`) was created by the admin mutation check, then deleted immediately; Sanity counts returned to 184 documents / 96 users and no customer data changed.

## 6. Remaining blockers and required approvals

- Clerk Production read-only access/export — required to finish Production identity audit and run the owner-assisted dry-run.
- Owner must confirm control of both Production Clerk accounts out of band and explicitly approve the two `--confirm` writes (admin and protected relay). No real-user link has been written yet.
- Temporary Production key in `~/.tunisiska-secure-backups/clerk/production.env` must be deleted after approved reconciliation work, and the temporary key removed in Clerk dashboard.
- Preview deployment is verified but Vercel Authentication protection must stay in place; when Preview env copies were removed, authenticated preview endpoints are no longer testable without re-adding env or a protection bypass.
- Owner approval before any Production backend deploy, OTA publication, real-user reconciliation write, protected-account change, duplicate deletion, Sanity token revocation, or GitHub push.
- Production Vercel env gaps observed: `RECOVERY_CODE_PEPPER` is missing (recovery-code hashing falls back to unsalted SHA-256; currently 0 recovery codes exist), `CORS_ALLOWED_ORIGINS` is missing (server allows all origins when empty), `ONLINE_PAYMENTS_ENABLED` is unset (Stripe remains disabled as required).
- Residual direct Sanity risk: the previously exposed Sanity token remains active and the dataset still allows direct access; backend authorization does not remove that risk. Token containment requires the separate approval in `docs/SANITY-TOKEN-CONTAINMENT.md`. No token was rotated or revoked.

## 7. Canonical profile selection hotfix (2026-12-31)

- Root cause: after the legacy `clerkProdId` write and owner edits, `HiUjQBQ9ExUpexm6nDarBy` also carried `clerkId: user_339A...` and `isAdmin: true`; profile selection without an explicit canonical document could choose a duplicate instead of `Eiw57G9wlN7pMt4O6fAflh`.
- Fix: explicit `canonicalDocId` on verified identity links is authoritative; `getSanityUserDocs` accepts only that exact non-placeholder document. Without it, exactly one non-placeholder candidate is required; zero or multiple candidates throw `CanonicalProfileError` 409 (`canonical_profile_missing` / `canonical_profile_ambiguous` / mismatch/placeholder). Admin authority requires one canonical non-placeholder document. No selection by points, `isAdmin`, creation date or query order. All profile/wallet/referral/recipient/webhook/recovery/admin ensure paths pass `canonicalDocId`; the legacy `/api/update-user-points` target resolver now rejects placeholders/unknown targets and maps Sanity document IDs to the verified canonical identity instead of creating deterministic duplicates.
- Approved backfill: `canonicalDocId` set on server-only identity records for admin `production-user_3OAZL...` → `Eiw57...` and protected `production-user_3O7Mm...` → `CmWlK...`; `HiUj...` untouched.
- Regression tests: `test-identity-resolution.mjs` **25/25** (includes duplicate scenario, missing `isAdmin`, conflicting `clerkProdId`, canonical precedence, ambiguity/placeholder failures); `test-sanity-read-policy.mjs` **15/15**.
- Local real-data, Preview and Production checks: admin resolves `Eiw57...` with 220 points, admin true, export/gateway allowed; protected resolves `CmWlK...` non-admin; Dev ordinary resolves its own profile with 100 points/4 transactions and is denied admin operations; genuine new Production user resolves its own single document; returning ordinary dry-run resolves `6tPn...`; Sanity stayed **190 documents / 96 users** with unchanged hash and no added/changed/removed documents during verification.
- Verification incident: an initial Production admin check called `/api/update-user-points` with a Sanity document ID and created a test artifact `users-Eiw57G9wlN7pMt4O6fAflh`. OTA was stopped; the artifact was backed up to `~/.tunisiska-secure-backups/release-2026-12-31-canonical-fix/incident-test-artifact-users-Eiw57.json` and deleted; the endpoint target resolver was fixed, redeployed and re-verified. Baseline hash restored to `778dac...`.

### 7.1 `HiUjQBQ9ExUpexm6nDarBy` evidence and proposed safe correction (not executed)

- Current state: created 2025-09-24 by project member `pUPES9n29`; `clerkId: user_339A...`; `clerkProdId: null`; `isAdmin: true`; no placeholder/recovery flag; no points, transactions, referrals, orders or other data. Last updated 2026-12-31T03:16:58Z.
- History: server token author `pen4GtuRq` added `clerkProdId: user_3OAZL...` at 03:02:33Z; project administrator `psHqtk2m0` added `isAdmin: true` via `createOrReplace` at 03:09:15Z and removed `clerkProdId` via `createOrReplace` at 03:16:58Z. `Eiw57...` remains the canonical admin profile with 220 points and the explicit identity link.
- Proposed correction (requires fresh verified backup and explicit owner approval; do not delete): on `HiUj...` only, restore `isAdmin: false` (or unset) and mark `recoveryPlaceholder: true` / `linkedToCanonicalId: Eiw57...` so it cannot act as an admin or be selected as an authoritative profile. Do not change `clerkId`, points or wallet data.

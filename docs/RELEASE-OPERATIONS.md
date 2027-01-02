# Release Operations — Two Separate Production Changes

**Status:** 2026-12-29. Prepared procedures only. Nothing in this document has been executed. No production deployment, credential change, dataset change, migration, OTA publication, or store submission has happened.

**Release decision (2026-12-29):** The owner selected **Option B — new native builds for iOS and Android, version `1.0.8`**. The production configuration for version `1.0.8` is prepared and frozen. Development is frozen. All execution steps below stay blocked until the owner gives explicit approval.

**Hard rules for both operations**

- Do not access, change, rotate, or create anything in the client's Stripe account. Stripe stays disabled and is a separate future client-led task.
- Do not print secrets or customer data in logs, tickets, or chat.
- Each operation needs its own explicit owner approval. Do not combine the two changes into one step.
- **No rollback may restore a compromised credential or an insecure unauthenticated endpoint.** Use a forward fix instead.

---

## Operation 1 — Emergency Sanity security containment

**Goal:** Remove the exposed Sanity write token and close the unauthenticated production Sanity endpoints, while keeping existing Development authentication and recovery flows available.

**Current confirmed exposure:** the production Sanity dataset is public read with `readWrite`; the old `write` token (robot `pen4GtuRq`) is embedded in old native bundles and in Vercel env; production `/sanity/export` and `/api/sanity` are reachable without authentication; the public dataset contains customer contact data, push tokens, orders, friend requests, and WhatsApp admin fields (see `docs/SANITY-PUBLIC-DATA-PROTECTION.md`).

### 1.1 Required approvals

1. Create a new server-only Sanity token (credential creation).
2. Change non-Stripe Vercel Production environment variables (credential/env change).
3. Deploy the patched `server.mjs` to Production.
4. Change the Sanity dataset read access / apply server-side read restrictions.
5. Revoke the old Sanity token `pen4GtuRq` (credential revocation).
6. Publish client updates (separate OTA/store approval) so old native users move to the gateway.

### 1.2 Steps (in order)

1. **Verify the backup.**
   - `~/.tunisiska-secure-backups/sanity/2026-12-29/sanity-production-export-2026-12-29.ndjson`
   - 172,774 bytes, 172 lines, SHA-256 `fa46f37331ee2563cd196c1b97f82f466e225a688ceada4f4068b46bffe07560`, mode `600`.
   - Do not continue if the checksum does not match.
2. **Create the replacement Sanity token** in Sanity Dashboard → project `ci4uj541` → API → Tokens. Use a clear name (for example `server-gateway-2026-12-29`) and the minimum role needed for gateway writes (`write`). Never put it in `EXPO_PUBLIC_*`, `app.config.js`, `eas.json`, or a client bundle.
3. **Update Vercel Production environment (non-Stripe only):**
   - Set `SANITY_API_TOKEN` to the new token.
   - Remove or stop using `EXPO_PUBLIC_SANITY_TOKEN`.
   - Set `CLERK_PROD_SECRET_KEY` (Production `sk_live_...`), `CLERK_DEV_SECRET_KEY` (Development `sk_test_...`), `CLERK_DEV_PUBLISHABLE_KEY` (`pk_test_...`), `CLERK_PROD_PUBLISHABLE_KEY` (`pk_live_...`).
   - Remove `EXPO_PUBLIC_CLERK_SECRET_KEY`.
   - Set `RECOVERY_CODE_PEPPER` (high-entropy secret).
   - Set `CLERK_PROD_WEBHOOK_SIGNING_SECRET` and `CLERK_DEV_WEBHOOK_SIGNING_SECRET`.
   - Keep `ONLINE_PAYMENTS_ENABLED` unset or `false`; do not change Stripe values.
   - Set `CORS_ALLOWED_ORIGINS` to the approved web origins.
   - Keep existing Development authentication and recovery variables intact.
4. **Deploy the patched `server.mjs`** (approval required). It provides:
   - authenticated mutations through `/api/sanity` with ownership and server-field checks;
   - admin-only `/sanity/export`;
   - authenticated wallet, `/api/users/ensure`, and recovery routes;
   - Stripe disabled with HTTP 503 by default;
   - strict per-instance Clerk token verification and Development recovery overlap.
   - **Read-protection note:** the candidate gateway currently lets unauthenticated queries through with the server token. Before closing containment, apply the read protection in §1.4 (dataset ACL / gateway read guard). Do not describe containment as complete while anonymous reads of customer documents remain possible.
5. **Verify the patched backend before revocation** (using curl or the existing staging checks; never print tokens):
   - `GET /health` → 200.
   - `POST /api/sanity/v2021-06-07/data/mutate/production` without auth → 401.
   - `GET /sanity/export` without auth → 401.
   - `GET /api/recovery/status`, `GET /api/wallet`, `POST /api/users/ensure` without auth → 401.
   - Public CMS reads still work.
   - Authenticated test account can read its own data and write allowed fields.
   - Unauthorized mutation tests stay refused (points/isAdmin/clerkId/other user/server-only types/query patch).
   - Online payment endpoints stay unavailable while disabled.
6. **Apply read protection and dataset access change** per §1.4. Verify anonymous customer-document reads are refused before proceeding.
7. **Revoke the old token `pen4GtuRq`** in Sanity Dashboard. Verify the old token now returns HTTP 401 (`Session not found`) on a read and a write. Do not delete the old token value from backups, but never restore it as an active credential.
8. **Publish client updates (separate approval)** so users receive a client that routes all Sanity traffic through the authenticated gateway and contains no Sanity token. Then monitor errors and re-export Sanity to compare counts and checksums.

### 1.3 Expected interruption and affected versions

- **Affected old native versions:** Android build 21 / runtime `1.0.6` / commit `03789b8c`; iOS build 39 baseline / runtime `1.0.7` / commit `98cca87` (reconstructed baseline used for native tests). Verify the current store build record before publishing. Both old native bundles embed the Sanity token and talk to Sanity directly.
- **Immediate effect after old-token revocation:** old native apps receive HTTP 401 for all Sanity-backed operations. This includes startup/home CMS content, profile bootstrap and updates, push-token registration, wallet, rewards, points transfer, referrals, friend requests, all booking/order creation and updates, driver toggle, and admin content. The app can still open, but Sanity data fails or shows empty/error states.
- **Unaffected or recoverable without data loss:** customer data in Sanity stays intact; Stripe stays disabled; cash and points records are not changed. Once users install the updated client (OTA or store build), gateway reads/writes resume with the new server token.
- **Old web clients:** continue through the server gateway only if the gateway is healthy with the new token. Direct anonymous Sanity access will stop when the dataset becomes private.
- **Recovery steps for affected users:** update the app to the new version, relaunch, and sign in if needed. No user data needs to be restored. Support should tell users to install the update. Do not give users a workaround that uses the old token.

### 1.4 Read protection to add before/with containment

The old dataset is public read (`aclMode: public`), so direct anonymous Sanity queries can read all documents. The patched gateway also forwards unauthenticated queries with the server token. Required changes (approval + implementation/verification):

1. Set the Sanity dataset to private read (custom ACL / no public unauthenticated query access) while the gateway uses the server-only token. Verify anonymous direct queries fail and gateway CMS reads still work.
2. Add a server-side read policy in `server.mjs`:
   - allow unauthenticated reads only for public CMS document types and fields (for example announcements, live status, schedules, terms, policy, footer, help/support, notification);
   - require a verified Clerk session for customer, order, friend, wallet, admin, WhatsApp, and recovery document types;
   - restrict non-admin reads to the caller's own records (profile, orders, friend requests) and block fields such as `expoPushToken`, `email`, `phone`, `password`, `code`, and other customers' records;
   - keep admin-only types and server-only recovery/identity types blocked for normal users.
3. Remove the legacy `user` document that contains a `password` field, after backup and owner approval.
4. Verify: anonymous `users`/`taxiOrder`/`shippingOrder` read → 401/403; public CMS read → 200; signed-in test account can read its own wallet/profile; cross-user read refused.

### 1.5 Rollback limitations (Operation 1)

- **Never re-enable the old Sanity token.** Even if old clients fail, do not restore `pen4GtuRq` or put the new token into client bundles.
- **Never redeploy the old unauthenticated server or re-open `/sanity/export` or `/api/sanity` mutations.**
- **Never roll back an OTA to an old embedded bundle that embeds the compromised token and bypasses the gateway.** After token revocation, old embedded bundles fail anyway and would also recreate the insecure runtime.
- If a problem occurs, roll forward: fix the gateway/read policy, deploy a corrected server, or publish a corrected client. A backend deployment rollback is allowed only to a build that keeps authentication and the revoked-token protection; otherwise it is prohibited.
- Restoring Sanity data from the secure NDJSON backup requires separate approval and must not restore credentials or public access.

---

## Operation 2 — Clerk Production migration and platform-specific OTA rollout

**Goal:** Move existing users to Clerk Production and deliver the gateway-based client through platform-specific OTA, while preserving Development authentication for the recovery overlap.

**Prerequisites (must pass before migration):**

- Google OAuth and Apple OAuth isolated-account tests pass; Apple private-relay claim or recovery path is verified (see `docs/MIGRATION-PLAN.md` and `docs/APPLE-PRIVATE-RELAY-RECOVERY.md`).
- Owner approves the protected `Haythem Dhahri` procedure and the recovery flow.
- Operation 1 containment or an approved equivalent security baseline is active; old Sanity token is revoked.
- Dry-run shows 100/100 with no warnings and 3 existing Production users preserved.
- Backend environment and previous deployment snapshot are ready. Stripe stays disabled.

### 2.1 Clerk migration (approval required)

1. Re-run the read-only dry-run; confirm 100 users to import, no warnings.
2. Run the approved import command; record the run ID.
3. Verify 100 users imported, 25 password-enabled, 100 `external_id` values, 3 existing users preserved, and no unexpected duplicates.
4. Read-only compare Sanity counts/checksums before and after; confirm 3 admins, 13 push tokens, 11 points records, 4+ friend requests, orders, and no destructive ID rewrite.
5. Run the login matrix: password-only, Google linked, Apple regular-email linked, Apple private-relay recovery/code claim, admin flags, new Production user, and negative mismatch test. Confirm Sanity `clerkProdId` patches the existing document and creates no duplicate.
6. Keep Development instance alive and issue/assist recovery codes during the overlap window. Do not retire Development until the 13 private-relay users and protected cases are handled.

### 2.2 Backend cutover (approval required)

1. Deploy the patched backend with explicit per-instance variables:
   - `CLERK_PROD_SECRET_KEY`, `CLERK_DEV_SECRET_KEY`, `CLERK_DEV_PUBLISHABLE_KEY`, `CLERK_PROD_PUBLISHABLE_KEY`;
   - `RECOVERY_CODE_PEPPER`;
   - `CLERK_PROD_WEBHOOK_SIGNING_SECRET` and `CLERK_DEV_WEBHOOK_SIGNING_SECRET`;
   - `SANITY_API_TOKEN` (new server-only token);
   - existing NativeNotify/WhatsApp variables;
   - `ONLINE_PAYMENTS_ENABLED=false` (or unset) and no Stripe changes.
2. Set webhook endpoints: Production `/api/webhooks/clerk/production`, Development `/api/webhooks/clerk/development`; verify signed events with a temporary test user and clean up.
3. Verify `/api/users/ensure`, wallet, daily reward, spend/refund/transfer, referrals, admin gates/export, recovery routes, gateway denials, and disabled-payment responses with isolated test users; clean up test data.

### 2.3 Platform-specific OTA rollout (separate approval)

The two platforms may have different runtime versions. Confirm the installed store build before publishing; do not assume both platforms match.

**Known verification baselines**

| Platform | Store/verification baseline | runtimeVersion | Commit |
| --- | --- | --- | --- |
| Android | Build 21 | `1.0.6` | `03789b8c` |
| iOS | Build 39 baseline (reconstructed) | `1.0.7` | `98cca87` |

The earlier EAS metadata in `docs/MIGRATION-PLAN.md` records published v1.0.6 builds 33 (iOS) and 21 (Android). Re-run `eas build:list --platform ios` and `--platform android` (read-only) before publishing and use the actual runtimeVersion in each build.

**Preflight (read-only):**

```bash
eas build:list --platform ios --limit 5
eas build:list --platform android --limit 5
eas update:list --branch production
```

**Android rollout:**

1. Set app version to match Android runtimeVersion (`1.0.6`).
2. Publish Android only, staged:

```bash
eas update \
  --branch production \
  --environment production \
  --platform android \
  --message "Production auth/security and relinking fix for Android 1.0.6" \
  --rollout-percentage 10
```

3. Verify `eas update:list --branch production` shows the Android update with runtimeVersion `1.0.6`.
4. Test a device with the existing v1.0.6 install (startup, sign-in, wallet, cash/points booking, disabled online payment UI, Live Activity not applicable, session persistence). Ramp 10% → 50% → 100% only after checks pass.

**iOS rollout:**

1. Set app version to match iOS runtimeVersion (`1.0.7` if build 39 is the installed store build; confirm with `eas build:list`).
2. Publish iOS only, staged:

```bash
eas update \
  --branch production \
  --environment production \
  --platform ios \
  --message "Production auth/security and relinking fix for iOS 1.0.7" \
  --rollout-percentage 10
```

3. Verify `eas update:list --branch production` shows the iOS update with runtimeVersion `1.0.7`.
4. Test a device with the existing store build: startup, sign-in/session, wallet, referral screen, cash/points booking, disabled online payment UI, and **actual Live Activity start/update/end**. Check the legacy 11-argument fallback on the old binary. Ramp 10% → 50% → 100% only after checks pass.

**Do not** publish one combined `--platform all` update when runtime versions differ. Publish and verify each platform separately.

### 2.3b Selected release method — Option B: new native builds, version 1.0.8

**Decision:** The owner selected new native builds for iOS and Android at version `1.0.8`. Option A (OTA on the old runtime versions) is not used. Development is frozen after this configuration change.

Use this path because OTA compatibility cannot be guaranteed:

- the current project fingerprint differs from both published build fingerprints;
- the iOS Live Activity native call changed and the legacy 11-argument fallback has not been tested on an installed old binary;
- the published artifacts expired and cannot be re-downloaded for inspection;
- Android and iOS use different runtime targets (`1.0.6` and `1.0.7`).

**Version and build-number increments**

- **Applied:** app version is `1.0.8` in `app.config.js`, `package.json`, and the root entries of `package-lock.json`. `runtimeVersion` uses `appVersion`, so the new builds use runtime `1.0.8` and cannot receive or share OTA updates with the old iOS `1.0.7` or Android `1.0.6` builds.
- `eas.json` uses `appVersionSource: remote` and `autoIncrement: true`. EAS increments the remote iOS `buildNumber` and Android `versionCode` automatically. This is not yet done. Before the approved build, read the current remote values with `eas build:version:get --platform ios` and `--platform android`, then run `eas build:version:set --platform ios` and `--platform android` to match version `1.0.8`.
- Application identifiers are unchanged: `com.alcatrazdev.tunisiskaservices` (iOS and Android), Live Activity extension `com.alcatrazdev.tunisiskaservices.NextDeparture`, App Group `group.com.alcatrazdev.tunisiskaservices`, EAS project `febc1a59-7c3b-4754-a888-3246bca56018`, iOS Team `8436MWNDM3`, and existing signing credentials. Do not create new identifiers or rotate signing keys.

**Production configuration already prepared**

- Version `1.0.8` in `app.config.js` and `package.json`; runtime policy `appVersion` gives runtime `1.0.8`.
- `eas.json` profile `production`: `distribution: store`, `channel: production`, `autoIncrement: true`, Android `app-bundle`, production public env with the Production Clerk publishable key, and no Sanity server token. `EXPO_PUBLIC_ONLINE_PAYMENTS_ENABLED` is explicitly `"false"`. Online payments stay disabled: card and combined options are hidden, and cash and points booking stay active.
- `eas.json` submit profile `production`:
  - iOS: Apple ID `dourrdourr7@gmail.com`, App Store Connect App ID `6765942795`, Apple Team `8436MWNDM3`. EAS still needs the App Store Connect app-specific password or an App Store Connect API key at execution time. Do not store it in the repository.
  - Android: service account key at `./google-service-account.json` (already gitignored), `track: production`, `releaseStatus: completed`. That file is not present in the working tree; place it there or configure the equivalent EAS credential before execution. The Play Console service account needs release permission.
- No server secret may be added to `eas.json`, `app.config.js`, or EAS client env.

**Preflight (read-only):**

```bash
npx eas whoami
npx eas build:list --platform ios --limit 5
npx eas build:list --platform android --limit 5
npx eas build:version:get --platform ios
npx eas build:version:get --platform android
```

**Build and automatic submission (approval required — not run):**

```bash
npx eas build --platform ios --profile production --auto-submit
npx eas build --platform android --profile production --auto-submit
```

- `--auto-submit` uses the `production` submit profile above. It uploads the iOS build to App Store Connect and the Android build to Google Play Console. Store review and public release remain separate owner/store steps.
- EAS Build/Submit can consume Expo plan quota or paid credits. Check the current Expo plan and billing before execution. No build or payment cost has been incurred so far.
- Verify the submitted build in TestFlight and Play Console, run the release smoke test, then release to users. Do not reuse the old `1.0.6`/`1.0.7` runtime for the new binary.
- If a problem occurs, forward-fix with a new build. Do not roll back to a client bundle that embeds the old Sanity token.

### 2.4 Expected interruption, recovery, and rollback (Operation 2)

- **Expected interruption:** password users keep passwords and sign in normally. Google and regular-email Apple users link by verified email on first sign-in. The 13 Apple Hide My Email users get a new Production identity and need a one-time recovery code or the legacy browser recovery path while Development stays alive. Users who already updated to the gateway client before migration continue to use Development auth until Production is enabled.
- **Recovery:** keep Development instance, old Clerk/Sanity backups, and recovery routes alive through the full window. Users on old native apps update via OTA/store to the gateway client. Protected accounts (`Haythem Dhahri`, admin accounts) need owner-assisted handling.
- **Rollback — Clerk import:** `clerk migrate undo <run-id>` is allowed only before real Production user traffic starts and with approval. After real users sign in, do not undo; it can break identity mappings. Logic is additive: remove a wrong recovery link only through the approved backup-and-repair procedure, never merge or delete user data.
- **Rollback — OTA:** `eas update:roll-back-to-embedded --branch production` restores the embedded bundle. This is **not allowed after Sanity containment** because the old embedded bundle embeds the compromised token and bypasses the gateway. Forward-fix by publishing a corrected OTA/native build instead. Before containment only, rollback to the previous update group or embedded bundle is allowed for that platform.
- **Rollback — backend:** redeploy the previous deployment artifact only if it keeps authentication, gateway protections, token-server-only handling, and disabled Stripe. Never restore the old server that exposed unauthenticated `/sanity/export` and `/api/sanity` mutations.
- **Rollback — credentials:** never restore the revoked Sanity token or any other compromised credential. Keep new server-only secrets only in server env.

---

## Approval checklist (both operations)

- [ ] Operation 1: create replacement Sanity token.
- [ ] Operation 1: update non-Stripe Vercel Production env.
- [ ] Operation 1: implement/verify gateway read protection and dataset read ACL.
- [ ] Operation 1: deploy patched `server.mjs`.
- [ ] Operation 1: revoke old Sanity token `pen4GtuRq`.
- [ ] Operation 2: isolated Google/Apple OAuth and private-relay tests pass.
- [ ] Operation 2: owner approves protected-account recovery procedure.
- [ ] Operation 2: run Clerk user migration.
- [ ] Operation 2: deploy Production auth/backend env and verify webhooks.
- [x] Release method decision: Option B — new native builds, version `1.0.8`.
- [ ] Option B: sync EAS remote version/build numbers to `1.0.8` (`build:version:set`) after reading current values.
- [ ] Option A (not selected): publish Android OTA (runtime 1.0.6) with staged rollout.
- [ ] Option A (not selected): publish iOS OTA (runtime 1.0.7, confirm first) with staged rollout.
- [x] Option B: set version `1.0.8` in app config, package files, and EAS production env.
- [ ] Option B: provide App Store Connect password/API key and `./google-service-account.json` credentials.
- [ ] Option B: run `eas build ... --auto-submit` for iOS and Android.
- [ ] Option B: verify TestFlight and Play Console builds, then release through store review.
- [ ] Separate later task: client-led Stripe reactivation and credential security.

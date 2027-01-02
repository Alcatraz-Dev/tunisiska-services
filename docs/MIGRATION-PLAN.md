# Migration Plan — Clerk Production, Backend Security, and EAS Update Readiness

**Last updated:** 2026-12-28  
**Current state (2026-12-29, readiness review):** Production domain, SSL, Hobby plan, auth warnings, Native API, secure dataset, EAS v1.0.6 compatibility, and Google/Apple OAuth custom credentials are configured. v1.0.6 iOS simulator email/password sign-in, wrong-password rejection, duplicate prevention, sign-out, and the Google OAuth handoff were tested. Apex TLS is fixed by pointing the apex A record to the existing free Vercel project while preserving all Clerk DNS records. New-user profile bootstrap and the welcome notification HTTP 400 error are fixed in code (not deployed). **Secure Apple Hide My Email recovery/relinking is implemented and locally verified (51/51 checks):** pre-cutover one-time recovery codes, post-cutover code claim, and a no-app legacy browser verification path for users who never opened the app before migration. **On 2026-12-29 the isolated end-to-end legacy browser path passed against an isolated staging backend** (imported fixture, canonical ID match, profile/wallet preservation, replay blocked, all test data removed; see §9.7). Dependencies were upgraded/overridden to remove the critical/high vulnerable versions that can be fixed compatibly; 2 high and 6 moderate audit findings remain in transitive UI/build tooling. **Critical blockers remain:** (1) Google OAuth end-to-end sign-in/linking is blocked on a dedicated Google test account; (2) Apple Private Relay/OAuth end-to-end sign-in/linking is blocked on a dedicated Apple test account and the Development-shared vs Production-custom Apple credential mismatch (13 private-relay-only users and the Haythem Dhahri conflict can lose access without recovery or owner-assisted linking); (3) v1.0.6 OTA compatibility is not fully verified because the published iOS/Android artifacts expired on 2026-12-23, the current fingerprint differs from both published build fingerprints, and the Live Activity fallback has not been exercised on an installed v1.0.6 device. Online card payments and paid wallet top-up are disabled in the candidate app and backend; Stripe verification is not a Clerk migration blocker and is recorded as a separate future client-owned task (see `docs/STRIPE-SECURITY-REMEDIATION.md`). **Nothing has been migrated, revoked, deployed, or published.**  
**Rule:** no destructive data operation, credential revocation, production deployment, or OTA publication without explicit owner approval.

**Related runbooks (2026-12-29):** separated production operations are in `docs/RELEASE-OPERATIONS.md`; public Sanity customer-record protection assessment is in `docs/SANITY-PUBLIC-DATA-PROTECTION.md`; iOS manual test steps are in `docs/IOS-MANUAL-TEST-GUIDE.md`; isolated Google/Apple OAuth steps are in `docs/OAUTH-ISOLATED-TEST-GUIDE.md`.

---

## 0. Verified status summary

| Area | Verified state |
|---|---|
| Domain | `tunisiskamegaservices.pp.ua`, NIC.UA order **2921842** (DNS order), active; DNS on NIC.UA name servers; Clerk records verified. Apex A changed from `135.181.41.169` to Vercel `76.76.21.21`; apex added to existing `tunisiska-mega-services` project; HTTPS 200 verified against the authoritative new IP. All Clerk CNAME/TXT records preserved. Old TTL (14400) may delay resolver caches |
| Clerk Production | Instance `ins_3O7CyUIhJzqulOYUHJ10JBQznxf`, app `app_32OceuvVRAK4dStrPkxwWctRFNs` |
| SSL checklist | **Issued** for both Frontend API and Account portal; live `https://clerk.tunisiskamegaservices.pp.ua/v1/health` returned `200` |
| Clerk plan | Personal workspace on **Hobby** (free) |
| Production auth warnings | Resolved: 100/100 dry-run users pass with **no warnings** |
| Native API | **Enabled**; `native_settings.api_enabled: true` verified from production Frontend API |
| Native apps | iOS prefix corrected to `8436MWNDM3`; Android added; custom redirect URL allowlisted |
| Google / Apple OAuth | **Configured** in Production; both show **Used for sign-in**. Google uses reused project/client + new secret; Apple uses existing App ID grouping + new Services ID/key. Triple-slash native redirect URL was added to the Clerk allowlist after the simulator exposed a mismatch; Google handoff opens Google sign-in; full isolated-account sign-in/linking pending |
| v1.0.6 iOS simulator | Local v1.0.6 Production-auth build on iPhone 17 Pro simulator: app launch, email/password sign-in, wrong-password rejection, duplicate-account rejection, sign-out, and session display verified. Full OAuth completion pending isolated test accounts. Android v1.0.6 emulator test passed startup/sign-in/error/OAuth-handoff checks (see §9.5) |
| Migration dataset | Complete and secured outside Git with mode `600`; checksums recorded below |
| OAuth relinking | **Blocked for Apple private relay:** Development used Clerk shared Apple credentials; Production uses a new Services ID, which returns a new private-relay email and new Apple provider user ID. The 13 Apple Hide My Email users will not relink by verified email; the 56 Google and 11 regular-email Apple users remain expected to relink by verified email. Apple app transfer (TN3159) does **not** apply; no transfer started. See §8 and `docs/APPLE-PRIVATE-RELAY-RECOVERY.md` |
| EAS Update v1.0.6 | Published iOS/Android builds use runtimeVersion `1.0.6`; version restored to `1.0.6`; JS fallback added for old Live Activity native bridge; production bundle env configured in EAS; **no update published** |
| Backend / rotation | Local syntax + read-only auth smoke tests pass; added authenticated idempotent `POST /api/users/ensure`; `POST /api/users/ensure` without auth returns 401; typecheck has only pre-existing Studio/missing-type errors; not deployed |
| New-user registration fix | Server `ensureSanityUserDoc` now uses an in-flight lock + deterministic `_id` + `createIfNotExists`; app calls `POST /api/users/ensure` after email sign-up and from `PushBootstrap` for all signed-in users. Not deployed, so Production endpoint is still old until approved |
| Welcome notification fix | `app/services/nativeNotifyApi.ts` now sends `message` (Native Notify indie endpoint requires `message`; `body` alone returned HTTP 400 `message is required`). Payload change is in code; live welcome send not triggered |
| Apex TLS | Apex `@` A record changed to `76.76.21.21`; domain added to existing free Vercel project `tunisiska-mega-services`; authoritative DNS and `curl --resolve` to new IP return HTTPS 200; Clerk CNAME/TXT records unchanged |
| Apple migration path | No Clerk automatic migration for social accounts; relinking is verified-email only and fails for private relay. Support request draft: `docs/CLERK-SUPPORT-APPLE-MIGRATION.md` (not sent). Recovery/relinking flow implemented and locally verified: `docs/APPLE-PRIVATE-RELAY-RECOVERY.md`; real Apple/Google browser tests pending owner assistance |
| Dry-run (current Production) | Re-ran after 3 existing Production users: `100 users checked`, `✓ 100 users to import`, `Dry run: nothing was written.` Production remains 3 users; import would create 100 users → 103 total |
| Approval gates | Waiting: real migration, backend deploy, credential rotation, OTA publish; Apple private-relay mitigation decision; Google isolated test account email; isolated Apple test account |

---

## 1. Clerk Production readiness

### 1.1 Domain and plan

- Production instance: `ins_3O7CyUIhJzqulOYUHJ10JBQznxf`
- Production app: `app_32OceuvVRAK4dStrPkxwWctRFNs`
- Development instance (source): `ins_32Ocetmc0MPYJ1OvzvjLwVkZGUk`
- Root domain: `https://tunisiskamegaservices.pp.ua`
- Clerk SSL Certificates: **Issued** (Frontend API + Account portal; last live check succeeded).
- Workspace plan: **Hobby**.
- Clerk Production publishable key validated against the Frontend API (`/v1/environment` returned `200`); `native_settings.api_enabled` is `true`.

### 1.2 Migration warnings resolved

Applied through `clerk config patch` on the Production instance only:

- `auth_password.required`: `true` → `false` (password authentication remains **enabled**)
- `user_model.first_name.enabled`: `false` → `true`, `required: false`
- `user_model.last_name.enabled`: `false` → `true`, `required: false`

Existing password users keep their passwords; OAuth-only users are not forced to create passwords. The Production frontend environment confirms `first_name: on`, `last_name: on`, `password: on`.

Second dry-run result:

```
100 users checked
✓ 100 users to import
Dry run: nothing was written.
```

### 1.3 Native API configuration (verified)

Enabled on Production via Clerk Dashboard → Developer → Native applications.

- iOS application:
  - App ID Prefix (Team ID): `8436MWNDM3` (corrected in Clerk from the mistaken `8436MWND3`)
  - Bundle ID: `com.alcatrazdev.tunisiskaservices`
- Android application:
  - Namespace: `com.alcatrazdev.tunisiskaservices`
  - Package name: `com.alcatrazdev.tunisiskaservices`
  - SHA-256 signing fingerprint (EAS production keystore): `B7:8A:FE:7B:C7:53:A5:52:DD:79:89:A2:18:F5:E5:30:6C:65:37:2D:91:F4:E0:8D:2C:5C:AD:8D:B9:A2:E8:B8`
- Mobile SSO redirect allowlist (shared by iOS and Android views):
  - `clerk://com.alcatrazdev.tunisiskaservices.callback` (auto-added)
  - `com.alcatrazdev.tunisiskaservices://callback` (auto-added)
  - `tunisiska-mega-service://oauth-native-callback` (added to match app code)
  - `tunisiska-mega-service:///oauth-native-callback` (added after the simulator showed `Linking.createURL` produces this triple-slash value for the Production/standalone build)
- Frontend API host: `clerk.tunisiskamegaservices.pp.ua`
- Associated domains / Digital Asset Links files are hosted by Clerk; Xcode associated domain entry: `webcredentials:clerk.tunisiskamegaservices.pp.ua` if passkeys/autofill are enabled later.

### 1.4 Google and Apple OAuth — configured (verified UI + redirect tests)

Both connections are enabled on Production (2 of Hobby's 3 connections) and the Clerk SSO list now shows **Used for sign-in** for both Google and Apple. No OAuth secrets exist in the repository or chat; secrets/private key are stored in Clerk and in mode-`600` files under `~/.tunisiska-secure-backups/oauth/`.

**Google (reused existing project/client)**
- Project: `tunisiska-services`; existing Web client `Tunisiska Services` kept; Client ID `423034400271-0r1ttbg0a8aur0muokctbafas1ja0tds.apps.googleusercontent.com`.
- Authorized redirect URIs: kept existing `http://localhost:3000/api/auth/callback/google` and `https://tunisiska-fast-food.vercel.app/api/auth/callback/google`; added `https://clerk.tunisiskamegaservices.pp.ua/v1/oauth_callback`.
- Google can no longer display existing client secrets. Added a **new additional secret** for Clerk while leaving the old secret enabled (no rotation/revocation). Saved to Clerk Production Google SSO; persisted after reload.
- Branding: corrected app name to `Tunisiska Mega Services`; kept existing live home/privacy/terms URLs at `https://tunisiska-mega-services.vercel.app`, `/privacy`, and `/terms` (all returned HTTP 200; no new pages published). Authorized domains now include `tunisiskamegaservices.pp.ua` alongside existing domains.
- Publishing/audience status: **In production**, External; scopes are openid/email/profile (non-sensitive), so Google says verification is not required. Branding ownership notice remains for the old Vercel home domain; it does not block sign-in.
- Clerk Google settings kept enabled for sign-up/sign-in, Email sync = **Add to the user**, and `Block email subaddresses = true` (validated 0 affected users).
- Isolated incognito redirect check passed: Google sign-in page opened with the correct `client_id`, `redirect_uri`, and scopes; no redirect error. On the v1.0.6 iOS simulator, the first Google attempt failed with `redirect url ... does not match an authorized redirect URI` because the app sent `tunisiska-mega-service:///oauth-native-callback`; after adding that URL to the Clerk allowlist, the iOS consent prompt and Google sign-in page for `tunisiskamegaservices.pp.ua` loaded correctly. Full sign-in with an isolated test account and existing-account linking are pending the owner's test email.

**Apple (existing App ID grouping preserved)**
- Authentication path: browser OAuth through Clerk (`useOAuth({ strategy: "oauth_apple" })`), with the native app also registered in Clerk Native API. `app.config.js` has `ASAuthorizationAppleIDProvider` in `infoPlist` but no native Sign in with Apple entitlement.
- Team ID / App ID Prefix: **`8436MWNDM3`**; corrected Clerk iOS Native app prefix from `8436MWND3` to `8436MWNDM3`.
- Existing App ID: `com.alcatrazdev.tunisiskaservices` (explicit, prefix `8436MWNDM3`, existing App Group kept). Enabled and saved **Sign In with Apple** capability on this App ID. Apple warned that capability changes invalidate provisioning profiles; OTA updates do not use profiles, and future native builds can regenerate them.
- New Services ID: `com.alcatrazdev.tunisiskaservices.web` (description `Tunisiska Mega Services Web`), Primary App ID = existing `com.alcatrazdev.tunisiskaservices`; domain `clerk.tunisiskamegaservices.pp.ua`; Return URL `https://clerk.tunisiskamegaservices.pp.ua/v1/oauth_callback`; saved and verified.
- New key: `Clerk Sign In with Apple 2026`, Key ID **`54A4L2636H`**, Sign in with Apple enabled for the existing App ID. The one-time `.p8` was downloaded and moved to `~/.tunisiska-secure-backups/oauth/apple-keys/AuthKey_54A4L2636H.p8` (mode `600`, PKCS#8 PEM verified). Existing Expo APNs key `2YX5F32YH6` left untouched.
- Clerk Apple SSO saved with Services ID, Team ID `8436MWNDM3`, Key ID `54A4L2636H`, `.p8` private key, relay email source `bounces+121541386@clkmail.tunisiskamegaservices.pp.ua`, and Return URL; persisted after reload. Email sync remains **Add to the user**.
- Apple Private Email Relay: registered `clkmail.tunisiskamegaservices.pp.ua` (Domain) and `bounces+121541386@clkmail.tunisiskamegaservices.pp.ua` (Email address) under Services → Configure Sign in with Apple for Email Communication; Apple reported **Successfully Registered** with **SPF** status, persisted after reload.
- Isolated incognito redirect check passed: Clerk Apple button opened Apple Account sign-in with `client_id=com.alcatrazdev.tunisiskaservices.web`, the correct `redirect_uri`, scope `name email`, and no error. Full sign-in with an isolated Apple test account/private-relay check is pending; no Apple sign-in was attempted with the owner's account.
- **Apple private-relay mismatch:** Development uses Clerk **Shared credentials** for both Apple and Google (verified in Clerk Dashboard). Because Development Apple sign-in ran under Clerk's shared Apple credentials and Production runs under the new Services ID `com.alcatrazdev.tunisiskaservices.web`, the same Apple ID receives a different private-relay email and a different Apple provider user ID in Production. The existing Production user `Haythem Dhahri` demonstrates this (see §3).

Do not run real customer migration until the Apple private-relay relinking blocker and isolated Google/Apple sign-in tests are resolved. Never paste OAuth secrets or Apple private keys into Git or chat.

---

## 2. Secure migration dataset

Builder script: `scripts/migration/prepare-dataset.mjs` (read-only; prints aggregate counts only).  
Private backup root: `~/.tunisiska-secure-backups` (mode `700`, outside Git).

| File | Mode | Size | SHA-256 |
|---|---|---|---|
| `clerk-users/clerk-development-users-2026-12-28.csv` | `600` | 14,458 | (official Dashboard CSV, already secured) |
| `clerk-users/clerk-development-api-export-2026-12-28.json` | `600` | 367,250 | `4354b3e6bfa52055e9b0abbc9a86793a73f8129aa94e2c1f062a28d62f343c29` |
| `sanity/sanity-production-export-2026-12-28.ndjson` | `600` | 172,066 | `e17d197afdc70ec752f5a856a348471443287a5b29c758d0f79746332c659d84` |
| `dataset/clerk-sanity-migration-dataset-2026-12-28.json` | `600` | 551,549 | `43f768829505d72f9a9e02a3c141d91855b1bc2905e799a4267faec20cda321f` |
| `dataset/migration-dataset-manifest-2026-12-28.json` | `600` | 2,710 | recorded in manifest |

Verified dataset counts:

- Clerk: **100** CSV rows matched to **100** API users; **25** password digests with hashers (matches API `password_enabled=25`); **56** Google; **24** Apple; **20** password-only; **0** users with both Google and Apple.
- Sanity export: **170** documents / lines; **90** `users` docs; **3** admins; **13** push tokens; **11** users with `points`; friend requests **4**; shipping orders **1**; taxi orders **1**; notification history **7**; existing duplicate/orphan findings unchanged.
- External accounts: **80** preserved in the API side of the combined dataset; **12** linked non-user Sanity documents recorded per user; full Sanity NDJSON preserves every document and relationship verbatim.

Preservation model:

- Passwords: `csv.password_digest` + `password_hasher` copied verbatim.
- Metadata: `api.unsafe_metadata`, `public_metadata`, `private_metadata` copied verbatim.
- External accounts: `api.external_accounts` copied verbatim for relinking validation (not present in Dashboard CSV).
- Admin permissions, points, referrals, friendships, orders, push tokens, profiles: preserved in `sanityUserDocs` and the full Sanity NDJSON export.
- No global Clerk/Sanity ID rewrite; Sanity IDs stay as Development IDs.

Approved import command (do **not** run until approved):

```bash
npx --yes clerk@4.8.0 migrate import \
  "$HOME/.tunisiska-secure-backups/clerk-users/clerk-development-users-2026-12-28.csv" \
  --source clerk \
  --app app_32OceuvVRAK4dStrPkxwWctRFNs \
  --instance prod \
  --yes \
  --runs-dir "$HOME/.tunisiska-secure-backups/clerk-migrations"
```

Dry-run command (already passed twice; no writes):

```bash
npx --yes clerk@4.8.0 migrate import \
  "$HOME/.tunisiska-secure-backups/clerk-users/clerk-development-users-2026-12-28.csv" \
  --source clerk \
  --app app_32OceuvVRAK4dStrPkxwWctRFNs \
  --instance prod \
  --dry-run \
  --runs-dir "$HOME/.tunisiska-secure-backups/clerk-migrations"
```

---

## 3. OAuth account relinking validation

Clerk's Dashboard CSV does not carry OAuth provider accounts. Per Clerk's migration docs, social sign-ins are not copied; instead, when the same providers are enabled on Production, Clerk links a provider sign-in to the imported account by **verified email address**. An imported address must be verified, otherwise Clerk creates a separate user.

Validation against the live Development data (aggregate only):

- Dashboard CSV: **100/100** users have verified email addresses; **0** unverified primary emails.
- Google: **56/56** external accounts are verified, have a `provider_user_id`, and their provider email exactly matches the account's primary email.
- Apple: **24/24** external accounts are verified, have a `provider_user_id`, and their provider email exactly matches the account's primary email.
- Apple private relay: **13/13** private-relay accounts match their primary email **within Development**; **0** Apple accounts have a different provider email **within Development**.
- **Critical correction:** Development uses Clerk shared Apple credentials, while Production uses the new Services ID. Apple generates the private-relay email per service/app, so on Production those 13 users will present a different `@privaterelay.appleid.com` address and a different Apple `provider_user_id`. They will not relink by verified email; Clerk will create a new Production user, `externalId` will be null, and the app will create a new Sanity user document instead of using the imported Development record. Do not treat these 13 accounts as relink-safe without a mitigation plan approved by the owner.
- Google `+` subaddresses: **0**, so `Block email subaddresses` does not block existing users. Google uses real verified Gmail addresses, so the 56 Google users remain expected to relink by verified email even though Development used shared credentials.
- No existing user has both Google and Apple connected; no ambiguous provider-email case found.

### 3.1 Existing Production Apple account conflict (verified read-only)

- Production contains a non-test account: `Haythem Dhahri`, user `user_3O7MmifhNysbNY9SWrWZRZT0ump`, primary email `zxwqmcx5y2@privaterelay.appleid.com` (Linked), Apple social account connected, no password, `external_id: null`, created 2026-12-28, last active via Chrome/Mac. **Do not delete, merge, or modify it without owner confirmation.**
- Development contains `Haythem Dhahri` user `user_3DMiZghOWrSuQa1JevGjCHjgxb4` with primary email `fjw8zcy6pt@privaterelay.appleid.com`, Apple external account provider user ID `000733.0a664e8b13804b6a853cdcb80ad196d7.0713`, and Sanity `users` document `CmWlKGmeS5Z9rLVB5ynApT` (plus three older duplicate Sanity documents with the same Development email under other Clerk IDs, a pre-existing data issue).
- The Production Apple account's provider user ID is `000733.2fc8c5db74a54bb9998aa38b2a51c8f5.0046`; it differs from Development because the Apple service identity is different. The two relay emails also differ.
- **Conflict result:** the Production account's email is not in the 100-user Development CSV, so the import will not collide by email. However, after import the same person will have two Production identities: the existing `user_3O7Mm...` (where Apple sign-in lands) and the imported `user_3DMi...` (which holds `external_id` and the Sanity mapping). Apple will not auto-link the existing Production account to the imported record by email. The existing account also has no Sanity document, so its first app OAuth flow would create a new Sanity document. This is the same failure mode that will affect the 13 Development Apple private-relay users.
- **Mitigation must be agreed before migration** (for example: contact/link affected private-relay users, or decide a controlled post-import identity/Sanity reconciliation that does not delete data). No destructive action has been taken.

Application-side linking design remains intact:

- Client canonical ID: `getCanonicalUserId(user) = user.externalId || user.id`; new Production users naturally use their Production `id`.
- Sanity lookups in `createNewUser`, wallet, admin, profile, and booking paths match `clerkId == canonicalId || clerkProdId == user.id`; they patch `clerkProdId` instead of creating a duplicate.
- Server `resolveAuthContext` sets `canonicalUserId = externalId || claimUserId || clerkUserId`; all wallet/referral/transfer/admin logic uses it.
- Clerk webhook `/api/webhooks/clerk` verifies Svix HMAC, uses `external_id || id` as canonical ID, patches the existing Sanity user document and never creates a new document when one exists; `user.deleted` intentionally preserves historical records.
- Clerk's own verified-email linking runs before the app sees the session, so a migrated Google/Apple user should arrive as the imported Production user with `external_id` set to the old Development ID. The webhook then emits `user.updated` (or `user.created` only in an unexpected non-link case) and the canonical lookup keeps the existing Sanity document.

Required post-credential test matrix (before cutover):

1. Password-only user: password login works; Sanity points/admin record unchanged.
2. Google user: “Continue with Google” signs into the imported Production account (same `external_id`, no new Production user, no new Sanity doc).
3. Apple user with regular email: same expectation.
4. Apple user with `@privaterelay.appleid.com`: signs into the imported account; private-relay email matches and no duplicate is created.
5. Admin user: admin flags/endpoints preserved after re-login.
6. Brand-new Production user: gets a new Production `id` and one new Sanity doc with no `external_id`.
7. Negative check: provider with a different email must not overwrite another user's Sanity record.

**Blocker:** test steps 2–4 require isolated Google/Apple test accounts. Step 4 (Apple private relay) is additionally blocked by the cross-environment private-relay mismatch described above.

---

## 4. EAS Update and v1.0.6 compatibility

### Verified published builds

Verified from EAS `build:view` on 2026-12-28 for the actual published store builds:

| Platform | Build ID | Version | Build number | runtimeVersion | Fingerprint hash | Channel | Commit | Artifact expiry |
|---|---|---|---|---|---|---|---|---|
| iOS | `6f961479-aa5b-44d7-99e7-c83e7531aa0f` | 1.0.6 | 33 | **1.0.6** | `16e53c58fce5327484cdbb1f22166361e462fe33` | production | `03789b8c` | 2026-12-23T20:10:25Z |
| Android | `3fca19a2-3c4a-4519-a536-3eb71602d41b` | 1.0.6 | 21 | **1.0.6** | `8a5225cf0bb8a60755df720b21a0aa158e2ade4c` | production | `03789b8c` | 2026-12-23T20:08:32Z |

- Actual artifact downloads on 2026-12-28 return S3 `NoSuchKey` (the artifacts expired on 2026-12-23, >30 days after build). The published binaries therefore cannot be downloaded, installed, or inspected in this pass. EAS metadata above is the authoritative build record.
- EAS channel `production` maps to branch `production`; `eas update:list --branch production` currently returns **0 updates**.
- v1.0.7 was only a version-string bump (`98cca87`); no v1.0.7 build or update exists. The working tree uses version **1.0.6** for the intended v1.0.6 OTA.
- `runtimeVersion` policy is `appVersion`, so an EAS Update published with app version **1.0.6** will target both builds (runtimeVersion 1.0.6). Current project fingerprint computed with `@expo/fingerprint` is `c20037fd8197b9d6730dd1b37d49daf0726dab16`, which **does not equal** either published build fingerprint; runtimeVersion matching alone does not make a native-different bundle identical. Use the Live Activity fallback and device-test on a v1.0.6 install before broad rollout; a new native build is safer if native parity is required.

### Native/runtime compatibility check

Commits after the v1.0.6 build (`03789b8c`) touched:

- `app.config.js` / `package.json`: version strings only (both restored to **1.0.6** for OTA).
- `babel.config.js` + 3 Babel devDependencies: build-time transform change only; no new runtime/native dependency.
- `app/lib/liveActivity.ts` + native Swift/TS module: the native `start` function changed from **11 positional arguments** to a single object record. The published v1.0.6 iOS binary still expects the old 11-argument signature.
- **Mitigation added:** `startNextDepartureActivity` calls the current object form first and falls back to the legacy 11-argument call when Expo reports an argument/expected mismatch. This is intended to preserve Live Activity behavior on published v1.0.6 iOS builds; Android has no Live Activity native bridge. **This fallback has not been exercised on a published v1.0.6 binary** because the artifacts expired; verify it on a device before full rollout.
- Dependency upgrades are JS/server-only (`@clerk/backend` 2.36.0, `@clerk/shared` 3.48.1, and safe overrides for cross-spawn/ws/axios/node-forge/terser); no new native modules were added. `npx expo export --platform ios` and `--platform android` both completed successfully with the updated dependencies (iOS 9.7 MB Hermes bundle, Android 9.7 MB Hermes bundle).

`npx expo config --type public --json` confirms:

```
version: 1.0.6
runtimeVersion: { policy: "appVersion" }
ios.bundleIdentifier / android.package: com.alcatrazdev.tunisiskaservices
updates.url: https://u.expo.dev/febc1a59-7c3b-4754-a888-3246bca56018
```

Production bundle configuration:

- `eas.json` production profile now uses the Production Clerk publishable key (previously the Development `pk_test_...` key).
- All public production bundle variables from the production profile were created in the EAS **production** environment (`APP_VARIANT`, Clerk publishable key, Sanity project/dataset, Stripe publishable key, server URL, support contacts, Google Maps key). EAS currently has no server secrets, which is correct: server secrets must stay on the backend host.

### OTA publication command (approval required — not run)

```bash
eas update \
  --branch production \
  --environment production \
  --platform all \
  --message "Production auth/security and relinking fix for v1.0.6" \
  --rollout-percentage 10
```

- Keep app version `1.0.6` at publish time; do not bump to 1.0.7 before this update.
- After publishing, verify `eas update:list --branch production` shows runtimeVersion `1.0.6` for iOS and Android, then ramp rollout after verification.
- Rollback if needed: `eas update:roll-back-to-embedded --branch production` (only update → old embedded bundle), or republish the prior update group if one exists; backend rollback is a separate deployment.
- A future native 1.0.7 build would use runtimeVersion `1.0.7` and would not receive this 1.0.6 update.

**Not verified on a physical device:** Live Activity fallback, full end-to-end Google/Apple sign-in (isolated accounts), real browser sign-in on `/recovery/legacy`, and actual on-device OTA delivery require device/browser testing and/or publishing a test update; no OTA has been published and no store submission is needed for a v1.0.6 runtime update. Because the published artifacts are expired and the current fingerprint differs, verify on a device with the installed v1.0.6 build before ramping beyond the first rollout group, or rebuild natively.

---

## 5. Backend security changes, local checks, and credential rotation

Existing uncommitted backend/security changes remain undeployed. Local checks performed on 2026-12-28:

- `node --check server.mjs` passed; `npx tsc --noEmit` exits 2 only for pre-existing Studio/missing-type errors, with no errors in recovery/Clerk files (`app/recovery.tsx`, `app/services/recoveryApi.ts`, `app/utils/clerkUser.ts`, `server.mjs` are not in the error output).
- Full authenticated local server test suite: **51/51 passed** against isolated temporary Production users and pre-existing Development test accounts. Covered strict per-issuer verification, recovery code issue/claim/replay/wrong-role, legacy recovery page/verify/Production-session binding/completion/replay, `/api/users/ensure` idempotency, wallet/daily reward/refund/spend/transfer, self points update/cross-user denial, referrals, Sanity gateway takeover denial, admin export gate, and signed webhooks with cross-secret/bad-signature rejection. Cleanup removed 6 temporary Clerk users and all test Sanity docs; Production stayed at 3 users, Sanity users at 90, and no recovery test records remained.
- Dependency security: upgraded `@clerk/backend` to `^2.36.0`; overrides `@clerk/shared` 3.48.1, `cross-spawn` 7.1.2, `ws` 8.23.4, `axios` 1.23.0, `node-forge` 1.5.0, `terser` 5.51.4. `npm audit --omit=dev` reduced from 22 (1 critical, 12 high, 9 moderate) to **8 (2 high, 6 moderate, 0 critical)**. Remaining: `css-select`/`domutils` high via `react-native-svg` 15.16.0 (no compatible fix; fix suggests major downgrade), moderate `expo`/`@expo/fingerprint`/`minimatch`, `i18next` (major 27 fix), and `react-native-svg`/`css-what`; major app/native upgrades were not applied to protect OTA compatibility.
- `npm ls --depth=0` exits 0; both `npx expo export --platform ios` and `--platform android` succeeded.
- Read-only local server smoke test (no production writes):
  - `GET /health` → `200`
  - `GET /api/wallet` without auth → `401`
  - `GET /api/wallet` with invalid bearer → `401`
  - `POST /api/sanity/.../mutate/...` without auth → `401`
  - `POST /api/webhooks/clerk` without signing secret → `503` (expected until `CLERK_WEBHOOK_SIGNING_SECRET` is set; signature check is `401` once configured)
  - `GET /sanity/export` without auth → `401`
  - `POST /api/update-user-points` without auth → `401`
- `npx tsc --noEmit` still fails with pre-existing missing Studio dependencies/types (`sanity`, `sanity/cli`, `@sanity/vision`, implicit `any` in `studio-tunisiska-services/**`) plus existing `global.css`/`Buffer` declarations in `app/_layout.tsx` and `app/utils/zip.ts`; **no errors in `app/lib/liveActivity.ts`, `app/services/userProfileApi.ts`, `app/services/nativeNotifyApi.ts`, `app/(auth)/sign-up.tsx`, or `server.mjs`**.
- New-user registration fix (code only, not deployed): `POST /api/users/ensure` requires a verified Clerk session, derives canonical ID only from the token (`external_id || user id`), returns the existing profile, and creates exactly one document with deterministic `_id` / `createIfNotExists`; in-process lock serializes concurrent calls. Local smoke test: `GET /health` → `200`, `POST /api/users/ensure` without auth → `401 {"error":"Authentication required"}`.
- Welcome notification fix: added `message: payload.message` alongside `body` in `app/services/nativeNotifyApi.ts`. Not exercised against a live device because that would send a real push; the observed Production error `HTTP 400: message is required` matches the missing required field.

Rotation order (after approval; never revoke before replacement is verified):

1. **Backups:** keep the secure dataset files and current database export immutable for the cutover; record new checksums.
2. **Sanity:** create new server-only tokens; update backend env (`SANITY_API_TOKEN`); deploy backend; verify read/write through gateway; keep old token active while v1.0.6/old clients exist; revoke only after approval.
3. **Stripe (deferred; separate client-owned task):** do not access, modify, rotate, or create credentials in the client's Stripe account as part of the Clerk migration. Online card payment and paid wallet top-up are disabled in the candidate by default (`ONLINE_PAYMENTS_ENABLED` / `EXPO_PUBLIC_ONLINE_PAYMENTS_ENABLED` unset or false); server payment endpoints return HTTP 503 `ONLINE_PAYMENTS_DISABLED`. Cash, wallet points, rewards, referrals, balances, and payment records are preserved. Reactivation and credential security are a future task requiring the client's involvement; client secrets must never be placed in `EXPO_PUBLIC_*` or bundles.
4. **Clerk:** keep Development instance alive for v1.0.6/old clients and recovery; after Production migration and verification, set `CLERK_PROD_SECRET_KEY`, new `CLERK_PROD_WEBHOOK_SIGNING_SECRET`, `CLERK_PROD_AUTHORIZED_PARTIES`; keep `CLERK_DEV_SECRET_KEY`/`CLERK_DEV_PUBLISHABLE_KEY`/`CLERK_DEV_WEBHOOK_SIGNING_SECRET` active during the recovery overlap; retire Development only after all 13 private-relay users (and protected/manual cases) recover or are handled.
5. **Other:** rotate NativeNotify/Google Maps/WhatsApp credentials as scheduled; update server env; remove old `EXPO_PUBLIC_*SECRET*`/client-write-token variables from deployment settings. Keep `REQUIRE_STRICT_PAYMENT_AUTH` off during the v1.0.6 overlap and enable after old clients are retired.

---

## 6. Final migration, testing, cutover, and rollback plan

### Phase A — Prepare (in progress; no user impact)

- [x] Google OAuth client configured (existing project/client + new secret) and saved in Clerk Production; redirect check passed.
- [x] Apple App ID capability, Services ID/return URL, key, Private Relay email source, and Clerk Production credentials configured; redirect check passed.
- [x] Triple-slash native redirect URL `tunisiska-mega-service:///oauth-native-callback` added to Clerk mobile SSO allowlist after v1.0.6 simulator exposed the mismatch; Google OAuth handoff opens Google sign-in.
- [x] v1.0.6 iOS simulator (local Production-auth build) tested: email/password sign-in (`Auth Test`), wrong-password rejection, duplicate-account rejection, session/profile display, sign-out confirmed. Manual email/password registration created Production user `user_3O7Re30OklwsOmqLlh4bR0Qau1k` and signed in; the missing-profile and welcome-notification causes were identified and fixed in code (see §5 and §9).
- [x] Apple migration analysis: confirmed no automatic social-account migration; Apple `transfer_sub` does not apply; support request draft and recovery flow design prepared (§8, §9).
- [x] Apex TLS fixed using existing free Vercel project (`tunisiska-mega-services`); apex A record now `76.76.21.21`, authoritative DNS + HTTPS 200 verified, Clerk DNS records preserved. Local resolver cache may show the old address until TTL expires.
- [x] New-user profile bootstrap made server-authorized and idempotent; welcome notification payload fixed (not deployed).
- [ ] Complete isolated-account Google sign-in and existing-account linking test (waiting for isolated Google test email from owner).
- [ ] Complete isolated-account Apple sign-in test, including Hide My Email/private relay, with an isolated Apple test account the owner confirms. The existing `Haythem Dhahri` accounts must not be used without explicit authorization.
- [ ] Complete owner-assisted browser test of `/recovery/legacy` (Development Google/Apple sign-in) and live Production Apple private-relay claim. Local server tests passed, but no real browser OAuth was completed.
- [x] Recovery/relinking flow implemented and locally verified; [ ] owner approval of recovery flow + protected Haythem manual procedure before migration; send Clerk support request if owner approves.
- [ ] Prepare production backend environment variables and previous deployment snapshot; do not deploy yet. Required new env: `CLERK_PROD_SECRET_KEY` (or `CLERK_SECRET_KEY` live), `CLERK_DEV_SECRET_KEY` (test), `CLERK_DEV_PUBLISHABLE_KEY` (test key for `/recovery/legacy`), `RECOVERY_CODE_PEPPER`, `CLERK_DEV_WEBHOOK_SIGNING_SECRET`, `CLERK_PROD_WEBHOOK_SIGNING_SECRET`. Set explicit per-instance vars; do not rely on `EXPO_PUBLIC_*` server fallbacks.
- [x] Android v1.0.6 Production-auth local build/emulator smoke test completed (see §9.5); [ ] published v1.0.6 artifacts expired and could not be installed; device test with an existing v1.0.6 install is still needed before broad OTA rollout.
- [ ] Confirm OTA plan and EAS production env; keep version at `1.0.6` until v1.0.6 OTA is live.

### Phase B — Migration (requires explicit approval)

1. Re-run the dry-run and confirm 100/100 with no warnings.
2. Run the approved `clerk migrate import ... --yes` command; record run ID.
3. Verify Production: 100 users, 25 password-enabled, 100 `external_id` values, 56 Google/24 Apple external accounts once linked; verify no unexpected duplicate users. Expect 103 total before linked sign-ins add any new private-relay Production users.
4. Read-only compare Sanity counts and checksums before/after; verify 3 admins, 13 push tokens, 11 points records, 4 friend requests, orders, and no destructive ID rewrite.
5. Test login matrix from §3 (password, Google, Apple, Apple private relay, admin, new user); verify Sanity `clerkProdId` patch on first login and no duplicate docs.
6. **Recovery window:** keep Development instance, all source accounts, and old credentials alive. Have the 13 private-relay users issue codes from an authenticated Development session where possible; users who never opened the app use `/recovery/legacy` while Development is still alive. Complete protected Haythem recovery manually with owner verification before retiring Development or revoking credentials.

### Phase C — Deploy backend and cut over

1. Deploy backend changes with explicit environment values: `CLERK_PROD_SECRET_KEY`/`CLERK_SECRET_KEY`, `CLERK_DEV_SECRET_KEY`, `CLERK_DEV_PUBLISHABLE_KEY`, `CLERK_DEV_ISSUER`/`CLERK_PROD_ISSUER` (defaults are set), `RECOVERY_CODE_PEPPER`, `CLERK_PROD_WEBHOOK_SIGNING_SECRET` at `/api/webhooks/clerk/production`, `CLERK_DEV_WEBHOOK_SIGNING_SECRET` at `/api/webhooks/clerk/development` (legacy `/api/webhooks/clerk` maps via `CLERK_WEBHOOK_INSTANCE`), plus existing Sanity/NativeNotify variables. Stripe stays disabled; Stripe credentials and reactivation are a separate future client-owned task. Never put server secrets in EAS/client env.
2. Set the Clerk Production webhook endpoint to `/api/webhooks/clerk/production` and the Development endpoint to `/api/webhooks/clerk/development`; verify signed events with a temporary test user (clean up afterward).
3. Verify `/api/users/ensure` profile creation, wallet, daily reward, spend/refund/transfer, referrals, admin gates/export, and Sanity gateway blocks using isolated Production test users; verify online payment endpoints remain unavailable while disabled; clean up test data.
4. Verify recovery routes in the deployed environment: status, Development code issue, Production claim, legacy page/start/verify/complete with an isolated test account; verify protected accounts return owner-assisted error.
5. Publish the v1.0.6 EAS Update to production with staged rollout (`--rollout-percentage 10`, then 50 → 100 after checks). Keep app version at **1.0.6**.
6. Monitor crashes/logs and support reports. Test a device already on the published v1.0.6 build (Live Activity start fallback, auth, recovery) before ramping beyond 10%; if native mismatch appears, stop rollout and publish a native build instead.
7. Keep Development Clerk instance, old Clerk/Sanity credentials, and source backups active through the full recovery window; rotate/retire only after recovery is complete and Production is stable. Do not touch the client's Stripe account or credentials.

### Phase D — Rollback

- **OTA:** `eas update:roll-back-to-embedded --branch production` (or republish the previous update group) to restore the embedded v1.0.6 bundle; backend is independent. Keep published v1.0.6 embedded bundle as fallback; do not bump version to 1.0.7 until rollback no longer needs this runtime.
- **Backend:** redeploy the previous deployment artifact; keep old secret values available until the new deployment is confirmed stable. Keep Development Clerk configured during rollback so old sessions/recovery remain valid.
- **Clerk import before production traffic:** if the import is faulty before users sign in, `clerk migrate undo <run-id>` can remove the created Production users (requires approval). Do not undo after real user traffic begins. Recovery links/metadata are additive; do not delete them without a backup.
- **Recovery rollback/repair:** if a wrong link is created, revoke it by server-side admin procedure (delete `authIdentity-production-<P>`/`identityGuard-<C>` only with backup, clear `publicMetadata.canonicalUserId`); never merge or delete user data. Protected accounts require owner approval.
- **Data:** never run a destructive Sanity `clerkId` rewrite. Restore from secure NDJSON/API/CSV backups only with approval if data corruption occurs. Keep `~/.tunisiska-secure-backups/` mode 600 backups immutable; at-risk user list is `metadata/at-risk-users-2026-12-28.json`.

### Approval gates — not yet authorized

1. Real Clerk user migration (`clerk migrate import ... --yes`).
2. Production backend deployment and production env secret changes.
3. Credential revocation/rotation of live Sanity, Clerk, or WhatsApp credentials. Stripe credentials are not touched; reactivation is a separate client-owned task.
4. Publishing the EAS Update (`eas update ...`).

Isolated OAuth testing still needs test-account assistance; no real customer migration may start until it passes.

---

## 7. Existing audit references

The earlier read-only audit and secret-exposure findings remain in this document's history; no new audit rerun was needed for this readiness pass. The dataset builder only adds a validated snapshot and relinking checks on top of the previously verified totals.

---

## 8. Apple Private Relay migration path — findings

### 8.1 Official migration path

- Clerk migration documentation (`clerk-to-clerk`, `plan-your-migration`, `how-the-cli-migrates-users`) confirms:
  - `clerk migrate import` imports users, passwords/hashes, and verified emails; **source Clerk user IDs become `external_id`** in the destination, and the destination mints new `user_` IDs.
  - Social external accounts are **not copied**. Clerk links a social sign-in to an imported user only when the provider presents a **verified email** that matches an imported verified email.
  - There is no documented mechanism to carry or pre-link a Development Apple provider account into Production when the Apple service identity changes.
- Development uses Clerk **Shared credentials** for Apple; Production uses our custom Services ID `com.alcatrazdev.tunisiskaservices.web` / Team `8436MWNDM3` / key `54A4L2636H`. Apple's private-relay address and provider user ID are scoped to the service/team, so the same Apple ID maps to different values in Production. The 13 Development Hide My Email users therefore cannot relink by verified email.
- Clerk support may be able to advise on an admin/API-assisted link (`createExternalAccount` exists for an already signed-in user; Backend API support for pre-linking an Apple external account is unconfirmed). A support request draft is ready at `docs/CLERK-SUPPORT-APPLE-MIGRATION.md`; it has **not been sent**.

### 8.2 Does Apple user transfer apply?

**No.** Apple TN3159 (`transfer_sub`, 60-day transfer window) applies only after a Sign in with Apple app is transferred between Apple Developer teams. Here the app remains under Team `8436MWNDM3`; only Clerk's Apple OAuth credentials change from shared (Clerk's team) to our own Services ID/key. We cannot use `transfer_sub`, cannot access Clerk's shared Apple credentials, and must not initiate an Apple app transfer. No Apple or Clerk transfer was requested.

### 8.3 Secure recovery and relinking design

Implemented and locally verified; details and test results are in `docs/APPLE-PRIVATE-RELAY-RECOVERY.md` (§8). Summary:

- Issue one-time, high-entropy recovery codes to the 13 affected accounts while they are still authenticated on the Development instance; store only hashes bound to the old canonical ID. Plaintext code is shown once in the authenticated app; never matched by name/email.
- After migration, the user signs in with Apple on Production (new Production Clerk user `P`, new relay email). The user enters the recovery code; the client never supplies a target user ID.
- The server verifies the Production session, confirms `P` is unlinked and has no non-empty data, validates the code hash (single-use, expiry, rate limits), finds the imported user with `external_id = old canonical ID C`, and atomically creates a one-to-one link `P ↔ C`. Admin accounts require additional owner/admin approval. No user or data is deleted or merged; all application data remains on canonical `C`.
- `resolveAuthContext` resolves canonical ID from the verified link first, then `external_id`, then Production user ID. If Clerk supports a native external-account link, use that instead; the app-level link is the fallback.
- Users who never opened the app before migration can prove the old Development account in a browser via `/recovery/legacy`; the Production session that started the flow must present the one-time completion code, so the shared browser link alone cannot bind a different Production account.
- Preserve both `Haythem Dhahri` accounts and the 3 existing Production users; do not delete, merge, or relink them without explicit owner authorization. `Haythem Dhahri` Development Apple private-relay, existing Production Apple, and admin accounts are protected/manual cases.

---

## 9. Latest fixes and verification (2026-12-28)

### 9.1 New-user registration and welcome notification

- `server.mjs`: added `POST /api/users/ensure` (`requireAuth`). It uses the verified Clerk session only, computes `canonicalUserId` server-side, and calls an idempotent `ensureSanityUserDoc` (per-process in-flight map + deterministic `_id` `users-<safe canonical ID>` + `createIfNotExists` + raced-read fallback).
- `app/services/userProfileApi.ts`: new authenticated helper `ensureServerUserProfile(getToken)`.
- `app/(auth)/sign-up.tsx`: calls `ensureServerUserProfile` after `setActive` on completed OTP registration (non-fatal warning on failure).
- `app/_layout.tsx`: `PushBootstrap` calls `ensureServerUserProfile` when `canonicalUserId` changes, covering all signed-in users and OAuth flows without client-chosen IDs.
- `app/services/nativeNotifyApi.ts`: sends both `message: payload.message` and `body: payload.message`; Native Notify indie endpoint requires `message`.
- Local verification: `node --check server.mjs` passed; local server `GET /health` → `200`; `POST /api/users/ensure` without auth → `401 Authentication required`; `npx tsc --noEmit` shows no errors in touched files (pre-existing Studio/missing-type errors remain).
- **Not deployed and not exercised end-to-end:** the Production backend still lacks `/api/users/ensure` until deployment approval. No live welcome push was sent to avoid disturbing a device. Payload check against Native Notify's `/api/indie/notification` with a deliberately unregistered test `subID` and the new `message` field returned **HTTP 201** (`That subID is not registered...`), confirming the HTTP 400 `message is required` error is gone without delivering a push to any device.

### 9.2 Apex TLS

- Added `tunisiskamegaservices.pp.ua` to existing Vercel project `tunisiska-mega-services` (`prj_8d3V9vakHYhvRr3UwjxAOCwSm26U`, free Hobby) which already serves the existing home/privacy/terms pages.
- Changed **only** the NIC.UA apex `@` A record from `135.181.41.169` to `76.76.21.21`. All Clerk records (`clerk`, `accounts`, `clkmail`, `clk._domainkey`, `clk2._domainkey`, `_dmarc`) were verified unchanged; `www` and `mail` A records were left unchanged.
- Verification: authoritative NS returns `76.76.21.21`; Cloudflare DoH returns `76.76.21.21`; `curl --resolve tunisiskamegaservices.pp.ua:443:76.76.21.21` returns HTTP 200 with title `Tunsiska Mega Services – Shipping, Taxi, Cleaning & More`; HTTP port 80 returns 308 to HTTPS. Old TTL 14400 means some recursive/local resolver caches may still hold the old address for a few hours; Chrome showed a cached certificate error, while Cloudflare DNS already returns the new record.

### 9.3 Dry-run and Production state

- Re-ran dry-run against current Production state (3 existing users): `100 users checked`, `✓ 100 users to import`, `Dry run: nothing was written.`, exit 0.
- Production still has 3 users (`user_3O7Re30OklwsOmqLlh4bR0Qau1k`, `Auth Test`, `Haythem Dhahri`). Expected post-import total: 103 users (100 imported + 3 existing), with no import collision warnings.
- Import behavior confirmed by Clerk docs: each imported user gets `external_id = source Development user ID` (preserves canonical application ID and Sanity mapping).
- 100-user strategy: 25 password-enabled users keep passwords; 56 Google users link by verified email; 24 Apple users split into 11 regular-email (link by verified email) and 13 Hide My Email (secure recovery/relinking required); 3 existing Production users preserved unchanged.

### 9.4 Workflow and read-only data audit

- Re-ran `node --env-file=.env scripts/migration/readonly-audit.mjs` (read-only): Sanity 90 `users` docs (all 90 have `clerkId`), 3 admins, 13 push tokens, 11 with points, 5 docs without matching Clerk user, 1 duplicate `clerkId` group, 2 duplicate email groups; orders: shipping 1, taxi 1; friend requests 4; notification history 7; announcements 1; no `withClerkProdId`, transactions, or referrals populated on existing docs. Clerk Development remains 100 users: 25 password-enabled, 56 Google, 24 Apple, 0 `externalId`.
- Local read-only auth smoke: `GET /health` → 200; `POST /api/users/ensure` without auth → 401; `GET /api/wallet` without auth → 401; `GET /sanity/export` without auth → 401; `POST /api/update-user-points` without auth → 401; `POST /api/webhooks/clerk` without signing secret → 503 (expected until configured).
- These checks confirm existing profile/points/order data and auth enforcement at the read/validation level; they do not replace approved end-to-end authenticated tests against a deployed Production backend.

### 9.5 Android v1.0.6 compatibility test (local Production-auth build)

- EAS Android build 21 is a store `.aab`; its artifact download returned HTTP 404 (artifact older than 30 days), so it could not be installed directly on the emulator. Built a local release APK from the current working tree with the Production EAS environment values (APP_VARIANT=production, `pk_live_...` Clerk key, Production Sanity/Stripe/server URLs).
- `npx expo prebuild --platform android --no-install` and `./gradlew assembleRelease` completed: **BUILD SUCCESSFUL**. Installed `app-release.apk` on `emulator-5554` (Android 17, arm64-v8a) with `adb install -r -d`; existing v1.0.1 was replaced successfully without uninstalling.
- Verified `versionName=1.0.6`, app launches to onboarding, then opens the Swedish sign-in screen with email/password, Google, and Apple buttons.
- Email/password Production auth check: entered existing Production test address `auth-test-20261228@example.com` with a wrong password. Clerk Production rejected it and the app showed the dialog `Inloggningsfel` / `Password is incorrect. Try again, or use another method.`; logcat: `ReactNativeJS: 'Sign in error:', 'Password is incorrect. Try again, or use another method.'`.
- Google handoff on Android: tapping **Fortsätt med Google** opened a Chrome Custom Tab to `accounts.google.com` showing `Choose an account to continue to tunisiskamegaservices.pp.ua` (account chooser; no isolated test account available to complete sign-in).
- Apple handoff on Android: tapping **Fortsätt med Apple** opened a Chrome Custom Tab to `appleid.apple.com` showing `Use your Apple Account to sign in to Tunis Mega.` (email/phone sign-in form; no credentials available to complete sign-in).
- Cleanup: generated `android/` build directory and temporary `baileys-auth/` were removed; package.json was unchanged; emulator app remains installed at v1.0.6 for inspection.

### 9.7 Isolated end-to-end legacy recovery verification (2026-12-29)

- Staging backend (`staging-api.tunisiskamegaservices.pp.ua`, isolated Vercel project, same code as `server.mjs`) was tested with temporary Production test account `user_3O7kRpiUfcZG46il9uGjrlpADZ4` and dedicated Development test account `tester@tunisiska.com` (`user_3LtLMbu28AbOGkHMKpBpveYjFcm`).
- An isolated imported Production fixture (`user_3O7nNfzZzalWO71wazNfEnWi997`, `externalId = user_3LtLMbu28AbOGkHMKpBpveYjFcm`) satisfied the existing `target_not_ready` check without changing recovery logic or weakening checks.
- Legacy browser start → Development sign-in/verification → completion code → Production completion returned **HTTP 200** `success:true`, `instance:production`, `linked:true`.
- `GET /api/recovery/status` returned `canonicalUserId: user_3LtLMbu28AbOGkHMKpBpveYjFcm`, matching the original Development test account; `GET /api/wallet` returned the preserved `100` points and same `referralCode`; `POST /api/users/ensure` returned exactly one existing Sanity document (`userDocumentCount: 1`, `_id JKcSdXPzs8e4Uz2HZDS6Rf`) with no duplicate; no customer/admin data changed.
- Replay checks: starting legacy recovery again returned **HTTP 409** (`This account is already linked to an existing account`); the used recovery state was marked used.
- Cleanup: removed temporary Production account and imported fixture (Production back to **3 users**), deleted the identity link, identity guard, recovery audit, all staging recovery states, and the test-created profile doc for the owner's earlier simulator test account; restored the tester Sanity document from snapshot (no `clerkProdId`, 100 points). Final counts: Sanity **90 users**, **0** guards, **0** links, **0** recovery states/audits, **0** temp docs. Temporary `/tmp` credentials and staging browser profile were removed. `tester@tunisiska.com`'s overwritten temporary password was replaced with a strong random password stored mode-600 in `~/.tunisiska-secure-backups/metadata/test-account-credentials-2026-12-29.txt`; the original password cannot be restored because only a hash exists in Clerk.
- Stripe test-mode regression was not run; by later owner clarification, Stripe is out of scope for this migration and online payments/paid top-ups are disabled in the candidate.

### 9.8 Still pending (not completed)

- Real Google OAuth end-to-end sign-in/linking: blocked on an isolated Google test account (owner email not yet provided); Google account chooser for `tunisiskamegaservices.pp.ua` was verified on both iOS web handoff earlier and Android Custom Tab. Do not use `haythemdh47@gmail.com` or the existing owner Production account without explicit authorization.
- Real Apple authentication end-to-end (including Hide My Email): blocked on an isolated Apple test account; do not use `Haythem Dhahri` without explicit authorization. Apple sign-in page for `Tunis Mega` was verified on iOS earlier and Android Custom Tab.
- Isolated end-to-end legacy browser recovery test against the staging backend **passed on 2026-12-29** (see §9.7). Real Production private-relay claim with an isolated Apple account remains pending.
- Physical-device tests against the published v1.0.6 binary: pending owner approval; published artifacts expired. Stripe reactivation and credential security are a separate future client task.
- Real migration, backend deploy, credential rotation, OTA publication remain unapproved and unexecuted. The 13 Apple private-relay accounts and Haythem Dhahri account conflict need owner-approved recovery/manual procedure before migration.

---

## 10. Final readiness report for approval (2026-12-28)

**Recommendation (updated 2026-12-29): NO-GO for real migration, live backend deployment, credential rotation, and v1.0.6 OTA publication.** The isolated legacy recovery path now passes end-to-end, but the blockers below remain.

**Ready / verified**
- Isolated end-to-end legacy browser recovery passed on the staging backend: canonical ID matched the Development test account, profile/wallet points preserved with no duplicate, replay blocked with HTTP 409, and all temporary data removed (§9.7).
- Secure recovery/relinking implemented: code issue/claim, legacy browser path for users who never opened the app, strict per-issuer token verification, server-only identity/recovery docs, atomic one-to-one links, metadata sync, protected/admin blocks, and instance-specific webhooks.
- Local authenticated test suite: 51/51 passed; temporary test users and all test Sanity documents cleaned up.
- Sanity profile creation and authenticated backend workflows verified locally: `/api/users/ensure` idempotent, wallet/daily reward/refund/spend/transfer, self points update/cross-user denial, referrals, gateway takeover denial, admin export gate, signed webhook verification.
- Dependencies: critical/high fixable vulnerabilities removed (22 → 8 audit findings, 0 critical, 2 high/6 moderate remaining, all in transitive tooling/UI packages without compatible safe upgrade); iOS and Android Hermes exports succeed.
- Published EAS v1.0.6 build metadata verified: both builds runtimeVersion 1.0.6, production channel, commit `03789b8c`, build numbers 33/21; **actual artifacts expired 2026-12-23** and return S3 `NoSuchKey`. Current fingerprint (`c20037fd...`) differs from both published build fingerprints; runtimeVersion matches but native parity is not proven.
- Secure affected-user list written to `~/.tunisiska-secure-backups/metadata/at-risk-users-2026-12-28.json` (mode 600).

**Explicit blockers before approval**
1. **Google OAuth:** blocked — no dedicated Google test account; real Google sign-in/linking cannot be completed without using owner/customer accounts.
2. **Apple Private Relay:** blocked — no dedicated Apple test account, and Development shared Apple credentials vs Production custom Services ID cause different private-relay email/provider ID for the 13 affected users; Clerk support reply is pending (`docs/CLERK-SUPPORT-APPLE-MIGRATION.md`). Live Production private-relay claim is not tested.
3. **v1.0.6 OTA compatibility:** blocked — published iOS/Android artifacts expired 2026-12-23 and cannot be installed; current fingerprint differs from both published build fingerprints; Live Activity legacy fallback and OTA delivery are not verified on an installed v1.0.6 device.
4. Protected Haythem Dhahri recovery procedure and owner approval to handle the conflict between existing Production Apple account `user_3O7Mm...`, imported Development private-relay `user_3DMi...`, and admin `user_339...`.
5. Deployed-backend tests (profile creation, workflows, recovery routes, webhooks) require approval to deploy; online payment endpoints return unavailable while disabled; Stripe reactivation is a separate future client task.
6. Published v1.0.6 binary device check of Live Activity fallback/OTA delivery is still needed; artifacts are expired, so test on a device that already has v1.0.6 installed or rebuild natively.

**Users who could still lose access**
- The **13 private-relay-only Apple accounts** listed in §9.1 / `at-risk-users-2026-12-28.json` (no password or Google fallback). Each must complete code claim or the legacy browser path while Development is alive, or receive owner-assisted recovery.
- **Haythem Dhahri** (protected Development private-relay `user_3DMi...` vs existing Production `user_3O7Mm...`; admin `user_339...` is a separate Google/password account blocked from automated recovery).
- Admin accounts `user_39Ln...` and `user_34Q5...` are blocked from automated recovery, but normal Google sign-in still works.

**Approval gates (not executed):** migration import; Production backend deployment/env changes; credential rotation/revocation; EAS Update publication; external Clerk support request.

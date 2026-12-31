# v1.0.8 Hotfix — Backend Deployment and OTA Release Runbook

**Status:** 2026-12-31. Backend deployed to Production and verified (canonical profile hotfix included). Staged 10% Production OTA group `9b5f9f02-9e0d-4e95-9b11-459de9dd38d3` published for runtime `1.0.8` on both platforms; physical-device verification is required before expanding the rollout.

## 1. Release facts

| Item | Value |
| --- | --- |
| App version | `1.0.8` (`app.config.js`) |
| Runtime version | `appVersion` policy → `1.0.8` |
| Production channel | `production` |
| Published iOS build | build `41`, version `1.0.8`, runtime `1.0.8`; EAS fingerprint `60c1cc9aac794cf748145e5643e5dcf1e9a83a12`; `ios-41.ipa` is arm64 device-only (`1.0.8` / `41`) |
| Published Android build | versionCode `23`, version `1.0.8`, runtime `1.0.8`; EAS fingerprint `fbbfa1312bbe3c8e1c2d584d506a743899a36b00`; AAB actual binary verified as `versionCode=23 versionName=1.0.8` |
| Current Production backend | `https://tunisiska-services-mhngkvb5w-alcatrazdevs-projects.vercel.app` (`dpl_7Fh2hvyipCBhEfStyJZeokPMTGfM`), aliased to `https://tunisiska-services.vercel.app` |
| Rollback backend target | `https://tunisiska-services-1leqlqmyo-alcatrazdevs-projects.vercel.app` (previous Production deployment) |
| Existing Production OTA updates | None (`eas update:list --branch production` shows no update groups) |

No native code or dependency changed in this hotfix. Keep version and runtime at `1.0.8`; do not rebuild native binaries unless the owner later asks.

## 2. Prepared OTA candidate (not published)

Candidate bundle exported with production public environment only (`EXPO_NO_DOTENV=1`, `APP_VARIANT=production`, production server URL and live publishable keys, `EXPO_PUBLIC_ONLINE_PAYMENTS_ENABLED=false`). Stored outside Git:

`~/.tunisiska-secure-backups/ota-candidates/hotfix-1.0.8/` (mode `700` files `600`)

| Platform | Hermes bundle | Bytes | SHA-256 |
| --- | --- | --- | --- |
| iOS | `entry-e83e275eecca87336816dff33df6aaf7.hbc` | 9,758,062 | `e1e876f8090f3c9248acd76c8910b67667e7490689fd2e9f4e2f05413e438f69` |
| Android | `entry-7f155ec60c7fbf65619a813a03ac25ad.hbc` | 9,754,429 | `e509cab40f0d1ed81e435950b3ab46a1d55b42d1f64d5f6d9f399555fa01d2fa` |

Verified in both candidate bundles: production server URL present; production Clerk publishable key present; Development Clerk publishable key absent; actual Development Clerk secret, environment Sanity token and Stripe secret absent; `newRelayAccount` and `owner_assisted_required` code present. See `verification.json` in the candidate directory.

## 3. Native compatibility and isolated test evidence

- **Android actual 1.0.8 binary:** prepared universal APK from the published AAB (versionCode 23 / versionName 1.0.8), replaced the embedded JS bundle with the candidate, ad-hoc signed with the local test key, installed on the isolated emulator. Verified signed-out recovery, signed-in recovery (staging backend), original profile, wallet 100 points/4 transactions, referrals, hidden admin controls, admin deep-link redirect. The production-environment candidate bundle was not run on a device because production backend is not yet deployed.
- **iOS actual 1.0.8 IPA:** format/version verified only (`1.0.8` build `41`, arm64 device-only). It cannot run on the simulator. The preview simulator app (different native version 1.0.7) with candidate iOS bundle verified signed-out and signed-in Account Recovery, signed-in original profile, hidden admin controls, admin deep-link redirects, Help & Support no admin controls, wallet 100 points/4 transactions, referrals, sign-out and signed-out recovery. No crash.
- **Staging test URL:** production app rejects cleartext HTTP (`CLEARTEXT communication to 10.0.2.2 not permitted`), so Android interactive tests used the HTTPS staging backend with a staging bundle; all API authorization tests ran on the local server with isolated fixtures and on the Vercel Preview with temporary Development fixtures.

## 4. Pre-deployment checks (required)

1. Owner approves this report, `docs/HOTFIX-1.0.8-RECONCILIATION.md`, and the exact commands below.
2. Confirm local branch `release/v1.0.8`, review `git diff`, and run:
   ```bash
   node --check server.mjs
   node --check identityResolution.mjs
   node --check scripts/migration/owner-assisted-recovery.mjs
   node scripts/security/test-identity-resolution.mjs
   node scripts/security/test-sanity-read-policy.mjs
   npx tsc --noEmit
   ```
3. Refresh verified backup (Sanity + Clerk Development; Clerk Production when read-only access exists) with mode `600` and verify SHA-256.
4. Confirm Vercel Production env: real `CLERK_PROD_SECRET_KEY` and `CLERK_DEV_SECRET_KEY` present in project settings; `SANITY_API_TOKEN` server-only; `ONLINE_PAYMENTS_ENABLED` unset or `false` (keep Stripe disabled); original points rules unchanged. **Do not change env values without separate approval.** Known gaps: `RECOVERY_CODE_PEPPER` missing (set before issuing any recovery code; currently 0 codes), `CORS_ALLOWED_ORIGINS` missing (defaults to allow all origins). `EXPO_PUBLIC_SANITY_TOKEN` in Vercel env is not used by the new production bundle.
5. Confirm no real-user Sanity write, token revocation or profile deletion is part of this deployment. The backend deployment is additive and schema-compatible: no migration is required.

## 5. Isolated backend test before production

Already executed for verification on 2026-12-31 (no Production deployment):

```bash
npx vercel deploy                 # preview deployment only, not Production
```

- Preview URL: `https://tunisiska-services-4jhb7132k-alcatrazdevs-projects.vercel.app`
- Deployment: `dpl_FF6xwa8aVEnEcgu2ySodYMpUmvMY`, target `preview`, protected by Vercel Authentication.
- Verified via `npx vercel curl` with isolated Development fixtures: health 200; anonymous session/recovery/export/ensure 401; test account session 200 `isAdmin:false`, recovery status 200, ensure same single profile, other-user points mutations 403, export 403, gateway users-all read 403, gateway mutation 403; Development admin fixture session 200 `isAdmin:true`, gateway count read 200, export 200, server-only `authIdentity` mutation 403. Both fixtures used temporary Clerk sessions that were revoked.
- Preview-only copies of the Development Clerk secret and Sanity token were added to Vercel Preview for the test and removed after verification. Production secrets were not changed.
- One isolated `helpSupport` test document (`policy-test-no-write`) was created by the admin mutation check and removed immediately; Sanity returned to 184 documents / 96 users, no customer data changed.
- Do not test with protected/real admin accounts unless the owner explicitly approves. If a future preview fails, stop; do not deploy Production.

## 6. Production deployment sequence

Execute only after Section 5 passes and the owner approves:

1. **Deploy backend Production:**
   ```bash
   npx vercel deploy --prod
   ```
2. **Verify Production:** `curl -s https://tunisiska-services.vercel.app/health` → 200; anonymous `/api/auth/session` and `/api/recovery/status` → 401; non-admin fixture returns `isAdmin:false`; owner-approved admin read-only session returns `isAdmin:true`; `/sanity/export` blocked for non-admin. Check Vercel logs for errors. Do not modify user data.
3. **Isolated OTA candidate test (not production publication):**
   - Already completed local OTA-equivalent test: candidate HBC injected into the actual Android 1.0.8 APK (versionCode 23) and run on the emulator against HTTPS staging; iOS candidate HBC run inside the preview simulator app (native 1.0.7) with local backend. No channel mapping changed.
   - Prepared EAS test-branch commands (run only after approval): publish to a separate test branch only, never the Production branch:
     ```bash
     npx eas-cli update \
       --branch hotfix-1.0.8-test \
       --environment production \
       --platform all \
       --message "v1.0.8 hotfix candidate - isolated test" \
       --non-interactive
     ```
     Verify the update group runtime is `1.0.8` and compare exported bundle hashes with Section 2.
   - Channel constraint: existing production binaries use the `production` channel. Do not change the production channel mapping to test the branch. To consume the test branch on a device, use a preview-channel native binary with runtime `1.0.8`; this requires a new preview native build (technically necessary only for full EAS delivery testing on iOS runtime 1.0.8 because iOS build 41 is arm64 device-only). Android actual 1.0.8 can continue local bundle-swap testing with the prepared candidate.
   - Delete/ignore the test branch after approval; it is not served by the Production channel.
4. **Publish OTA to Production** (only after the isolated test passes and owner approves OTA publication):
   ```bash
   npx eas-cli update \
     --branch production \
     --environment production \
     --platform all \
     --message "v1.0.8 hotfix: identity reconciliation, admin authorization and recovery UX" \
     --non-interactive
   ```
5. **Verify OTA:** `npx eas-cli update:list --branch production --limit 3 --json`; confirm group ID, runtime `1.0.8`, both platforms, and update contents. On actual iOS build 41 and Android versionCode 23 devices, confirm the update downloads and restarts; run the acceptance checklist: recovery signed-out/signed-in, original profile, admin retention (owner-approved fixture), ordinary user admin denial, wallet/orders/referrals/points intact, account switching.
6. Only after verification, update the reconciliation links/records as separately approved; do not delete duplicate profiles or revoke Sanity tokens without separate approval. Git commit local only; push to GitHub only if explicitly approved.

## 7. Safe rollback procedure

### 7.1 Backend rollback (Vercel)

If Production backend deployment causes errors, roll back to the previous Production deployment:

```bash
npx vercel rollback https://tunisiska-services-1leqlqmyo-alcatrazdevs-projects.vercel.app --yes
```

Verify `npx vercel inspect https://tunisiska-services.vercel.app` shows the previous deployment ID/URL and check `/health`.

- This restores the previous server code; it does not undo Sanity writes.
- **Do not use backend rollback after any owner-assisted reconciliation write** (`authIdentity` / `clerkProdId` links) because the old server does not resolve those links. In that case fix forward instead, or get owner approval for a reviewed rollback plan.
- No automatic data rollback exists. Restore Sanity only from the verified backup with explicit approval; never delete/merge real accounts to roll back.

### 7.2 OTA rollback (EAS Update)

The hotfix would be the first Production OTA update. After publication, get its group ID:

```bash
npx eas-cli update:list --branch production --limit 3 --json
```

Roll back to the previous update (here, the embedded 1.0.8 bundle):

```bash
npx eas-cli update:rollback <GROUP_ID> --platform all --non-interactive
```

Verify with `npx eas-cli update:list --branch production --limit 3 --json` and on an actual 1.0.8 device (app restarts to embedded bundle).

- OTA rollback reverts the JavaScript hotfix only. It does not revert backend code or Sanity data. The embedded 1.0.8 bundle still has the identity/admin regression, so rollback is an availability fallback only; fix forward when possible.
- If a later update exists, target that latest update group; EAS republishes the previous group, or the embedded update when none exists.
- Never delete EAS updates or branches during rollback.

## 8. Required approvals

- [x] Isolated preview backend deployment — completed with temporary Development fixtures; preview env copies removed.
- [x] iOS simulator signed-in regression tests — completed with Maestro against local backend.
- [x] Clerk Production read-only audit and owner-assisted dry-runs — completed read-only; no real-user link written.
- [ ] Owner out-of-band confirmation of control of both Production Clerk accounts and approval of the two `--confirm` reconciliation writes (admin `user_3OAZL...` → `Eiw57G9...`, protected `user_3O7Mm...` → `CmWlKG...`).
- [ ] Final verification report approval.
- [x] Production backend deployment — `dpl_HtmgJVDA3J6FypH3nFPBe7uhh54C`, then forward fix `dpl_7Fh2hvyipCBhEfStyJZeokPMTGfM` (current).
- [ ] Isolated EAS OTA test branch publication (optional; local OTA-equivalent tests are done) and, if full iOS EAS delivery testing is required, a preview-channel native build at runtime 1.0.8.
- [x] Production OTA publication — staged 10% on `production` for runtime 1.0.8; see Section 9.
- [x] Production verification with real admin/protected/new/ordinary accounts — see Section 9; physical-device verification is still required before expanding rollout.
- [ ] Any protected-account change, duplicate cleanup, Sanity token revocation, production env change, temporary Clerk key deletion, or GitHub push.

## 9. 2026-12-31 execution record

- Preview test deployment: `dpl_38NqGBnR9gYZceFqRd7wNEmZcoA3` (Vercel Authentication protected). Temporary Preview copies of `SANITY_API_TOKEN`, `CLERK_DEV_SECRET_KEY` and `CLERK_DEV_PUBLISHABLE_KEY` were added for the test and removed afterward; Production secrets were not changed. Dev ordinary session: session 200 `isAdmin:false`; ensure same single profile; wallet 100 points/4 transactions; other-user points 403; export 403; gateway users-all 403; server-only mutation 403; public CMS 200; anonymous 401; Stripe 503.
- Production deployments: initial `dpl_HtmgJVDA3J6FypH3nFPBe7uhh54C`; current forward fix `dpl_7Fh2hvyipCBhEfStyJZeokPMTGfM` (`https://tunisiska-services-mhngkvb5w-alcatrazdevs-projects.vercel.app`, aliased to `https://tunisiska-services.vercel.app`).
- Production verification: health 200; anonymous session/ensure/wallet/export 401; public CMS 200; Stripe 503; admin session `isAdmin:true`, canonical `user_339A...`, canonicalDocId `Eiw57...`, ensure one document, wallet 220 points/0 transactions/0 referrals, recovery linked, export 200, gateway users-all 96; protected session `isAdmin:false`, canonical `user_3DMi...`, canonicalDocId `CmWlK...`, ensure one document, wallet 0, recovery linked, export/gateway 403; genuine new Production user own single document/0 points/export 403; Dev ordinary 100 points/4 transactions and all admin gates 403; legacy points target rejection: placeholder 409, unknown 404. Sanity stayed 190 documents / 96 users with unchanged hash `778dac57159deaf59dbebd7c7a61daad07d87a677175ad38be86c31c1300ba8f`; no added, changed or removed documents; orders/referrals counts unchanged; `HiUj...` untouched.
- Incident: an initial admin verification call to `/api/update-user-points` with a Sanity document ID created a test artifact document; OTA was stopped, the artifact was backed up and deleted, the target resolver was fixed and redeployed, and baseline hash was restored (see `HOTFIX-1.0.8-RECONCILIATION.md` §7).
- EAS OTA: staged Production publication on branch `production`, environment `production`, platform `all`, runtime `1.0.8`, rollout **10%**, git commit `853f52240d83b6d9030673d411298183a804376e`. Group ID `9b5f9f02-9e0d-4e95-9b11-459de9dd38d3`; Android update `01a2ca38-2fcd-7301-b065-f0b2321cdbc3`; iOS update `01a2ca38-2fcd-7db2-a1ca-38bde1572a5b`. Verified with `eas update:list --branch production --json`: runtime `1.0.8`, platforms `android, ios`, `rolloutPercentage: 10`. Verified production channel `019d4097-c7a7-7aca-98f1-26dfb6bc7717` remains mapped to branch `production` (`019d4097-c5fd-7143-b474-b0cdc588c84e`); mapping unchanged. Stop after 10% for physical iPhone and Android device verification before expanding to 50% or 100%.

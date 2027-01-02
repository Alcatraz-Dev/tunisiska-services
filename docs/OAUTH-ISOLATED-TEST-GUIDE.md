# Google and Apple OAuth — Isolated-Account Test Guide

**Status:** 2026-12-29. Prepared guide. Full OAuth completion is still blocked on isolated Google and Apple test accounts owned by the owner. Do not use customer accounts or the owner's existing Production account (`Haythem Dhahri`) for these tests.

## 1. Accounts and builds needed

- **Isolated Google account:** a Google account that has never signed in to this project.
- **Isolated Apple account:** an Apple ID that has never signed in to this project. Use Hide My Email for the private-relay test.
- **Current iOS simulator app (`com.alcatrazdev.tunisiskaservices.preview`)**: runs the reconstructed build 39 baseline with Development auth (`pk_test_...`) and the staging gateway. Use it for Development OAuth handoff and sign-in tests.
- **Production-auth build**: a local build with the Production publishable key (`pk_live_...`) and staging/Production backend. Use it for Production sign-in tests. Do not use a customer build or publish any build for this test.

Store temporary test-account passwords only in the secure file under `~/.tunisiska-secure-backups/metadata/`; never send them in chat or commit them.

## 2. Google OAuth test (isolated account)

1. Sign out of the current test account on the iOS simulator.
2. On the sign-in screen tap **Fortsätt med Google**.
3. Expected: a browser sheet opens `accounts.google.com` with `client_id` for Tunisiska and account chooser for `tunisiskamegaservices.pp.ua`.
4. Choose the isolated Google account and approve sign-in.
5. If iOS shows `Open in "Tunisiska Mega Preview"?`, tap **Open**. This is the redirect back to `tunisiska-mega-service:///oauth-native-callback`.
6. Expected result in the app: signed-in home/profile screen loads, no OAuth error dialog.
7. Check in the Clerk Dashboard (Development for preview build; Production for Production-auth build):
   - one user is created or linked for the isolated account;
   - on Production new-account test, the user has its own Production `id` and no `external_id`;
   - no existing user or Sanity document was changed.
8. Check Sanity/staging for the isolated test profile: at most one new `users` document; no duplicate for the same Clerk ID.
9. Force-close and relaunch the app. Expected: session persists.
10. Sign out and confirm the sign-in screen returns.

**Existing-account linking test (Production):** this must be done only after the Clerk import (or with a controlled isolated imported fixture approved for staging). Sign in with Google using an isolated account whose verified email matches an imported test user. Expected: the imported Production user is used (`external_id` present), and the existing Sanity document is updated with `clerkProdId` — not duplicated. Do not test this with real users.

## 3. Apple OAuth test (isolated account)

1. Sign out on the iOS simulator.
2. On the sign-in screen tap **Fortsätt med Apple**.
3. Expected: Apple sign-in page for the app/Clerk domain opens.
4. Sign in with the isolated Apple ID. For the private-relay case, choose **Hide My Email**.
5. Return to the app via the redirect callback.
6. Expected result: signed-in home/profile loads, no error dialog.
7. Check Clerk Dashboard (Development for preview build; Production for Production-auth build):
   - a user exists with the Apple external account;
   - record whether the email is a `@privaterelay.appleid.com` address (do not share the address in chat);
   - on Production, confirm the known difference: Development shared Apple credentials and Production custom Services ID produce a different relay email and provider user ID for the same Apple ID.
8. Check Sanity/staging for the isolated profile: one new `users` document only.
9. Force-close and relaunch; expected: session persists.
10. Sign out.

**Private-relay recovery/claim test (after approval):** sign in with the isolated Apple ID on the Production-auth build, then open **Recover an existing account** and enter a controlled recovery code issued for a controlled imported fixture (not a real customer). Expected: link is created for that fixture's canonical ID; original profile/wallet is preserved; replay is refused. Real Production private-relay claim stays blocked until the Clerk import or an approved controlled Production fixture exists.

## 4. What to report back

- Which step failed or passed.
- Exact on-screen error text and whether the browser opened and returned to the app.
- For checks: user count before/after, whether `external_id` exists, whether a new Sanity document was created (count only).
- Whether Hide My Email was used and whether the Production relay behavior matched expectations.
- Do not share passwords, tokens, emails, phone numbers, or full user records.

## 5. Cleanup

- Sign out of test accounts on the simulator.
- Revoke test sessions and remove isolated test users/documents only after the owner confirms they are test-only; never touch existing customer data.
- Remove temporary credentials/passwords from non-secure locations.
- Do not run payments in any OAuth test. Online payments stay disabled.

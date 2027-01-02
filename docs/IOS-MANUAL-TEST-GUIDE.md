# iOS Manual Test Guide — Reconstructed Build 39 Baseline

**Status:** 2026-12-29. Simulator is open in DeviceHub on iPhone 17 Pro (iOS 26.4.1, UDID `25806D91-52A6-4229-A4AF-D882ED2243A5`). The app `com.alcatrazdev.tunisiskaservices.preview` runs the reconstructed build 39 baseline with the v2 staging bundle (`EXPO_PUBLIC_SERVER_URL=https://staging-api.tunisiskamegaservices.pp.ua`, `EXPO_PUBLIC_ONLINE_PAYMENTS_ENABLED=false`). Stale deep-link dialog was dismissed; onboarding is showing.

## Test steps (owner manual interaction)

Use the dedicated Development test account from `~/.tunisiska-secure-backups/metadata/test-account-credentials-2026-12-29.txt`. Do not print the credentials.

1. **Sign in**
   - Tap `Gå vidare` on onboarding to reach sign-in.
   - Enter the test account email and password and tap `Sign in`.
   - Expected: home screen loads with staging data; no error dialog.
2. **Profile preservation**
   - Open Profile tab.
   - Expected: name `Tester`, tier `Standard Member` (100 points), existing menu items present (My Shipments, My Trips, Notifications, Language, Help & Support, Appearance, Widget guide).
3. **Wallet**
   - Open Services → Wallet & points (or from the profile/wallet entry).
   - Expected: `100 poäng`, daily reward week, Earn/Transfer actions, recent activity.
   - Expected: top-up section shows the notice `Buying points online is temporarily unavailable. You can still earn and use points.`; no paid top-up tiers.
4. **Referrals**
   - From Wallet, tap `Tjäna poäng` (or open deep link if asked).
   - Expected: Referrals screen loads immediately (not stuck on loading): Total points `100`, tabs `Din Kod`, `Användare (0)`, `Lägg till kod`, referral code visible, Copy/Share actions.
   - If iOS asks `Open in "Tunisiska Mega Preview"?`, tap `Open`.
5. **Cash booking**
   - Open Services → Taxi (or Shipping/Container).
   - Fill required fields with local test data. Do not use real customer details.
   - Under Payment method: expected only `Cash on pickup` and `Points (prepaid)`, plus `Online payments are temporarily unavailable. Please pay in cash or use points.`; no Card or Combined options.
   - Select `Cash on pickup` and complete a test booking. Expected: booking created on staging; order visible in My bookings; no payment attempt.
6. **Points booking**
   - Repeat with `Points (prepaid)` (use test points only, e.g. small amount). Expected: points deducted on staging and wallet balance updates; no Stripe call.
   - Note: this changes the staging test account balance. Tell the tester before proceeding so it can be restored/cleaned.
7. **Session persistence**
   - Force-close the app from the app switcher and relaunch.
   - Expected: app returns directly to signed-in home, without onboarding/sign-in.
8. **Sign out**
   - Profile → Sign out → confirm.
   - Expected: returns to sign-in/onboarding.
9. **Live Activity activation**
   - Confirm iOS Settings → Tunisiska Mega Preview → Live Activities is enabled (if the toggle exists).
   - Sign in again; on Home, wait for the next departure card.
   - Expected: Lock Screen/Dynamic Island Live Activity appears for the next departure, and logs show no argument-mismatch crash. Open Live status screen if needed; it should report Live Activities enabled.
   - If no departure exists or activation fails, note the exact screen/log message so the fallback can be checked.

## What to report back

- Which step failed or passed.
- Exact on-screen message for any failure.
- Whether the Live Activity appeared on Lock Screen/Dynamic Island.
- Do not send screenshots containing customer/PII data outside the secure folder.

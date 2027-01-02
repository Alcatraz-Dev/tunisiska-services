# Native Compatibility Tests — Isolated Staging Run

Date: 2026-12-29
Status: Completed locally within isolation boundaries. No production backend deploy, no OTA publish, no credential changes, no paid operations, no customer account changes.

## 1. Test matrix

| Target | Native baseline | Candidate JS | Result |
| --- | --- | --- | --- |
| Android | Runtime 1.0.6 / build 21 / commit `03789b8c`, preview package `com.alcatrazdev.tunisiskaservices.preview` | v2 staging HBC `entry-24c41c985e6586d2e08fb06a798bdb89.hbc` | Pass for startup, auth, session, navigation, wallet, orders, referrals, profile, gateway, and online-payment-disabled UI |
| iOS | Runtime 1.0.7 / build 39 / commit `98cca87`, preview bundle `com.alcatrazdev.tunisiskaservices.preview` | v2 staging HBC `entry-46d040a07750d55991a28d4c640c5e24.hbc` | Pass for startup, sign-in session, profile, wallet, referrals, disabled-payment UI, cash booking, session persistence, Live Activity activation, and sign-out; points booking blocked by insufficient test points and UI/validation defects |

Artifacts remain outside the repository in `~/.tunisiska-secure-backups/native-tests/` (baseline builds, staging bundles, Android run APK/XML/screenshots, iOS run app/screenshots). The first-run staging bundle results are kept there too; the v2 bundle contains the referral fix and disabled online payments.

## 2. What was verified

### Android v2 (emulator, staging services)
- **Startup/onboarding:** app launched to onboarding ("Snabb | Trygg | Smart | Stark | Gå vidare").
- **Authentication:** signed in with the dedicated Clerk Development test account; app loaded the staging gateway and ensured the test profile. Logcat showed `transport: 'API gateway (/api/sanity)'` and Clerk development keys warning.
- **Referral fix:** `tunisiska-mega-service:///profile/referral-users` loaded the Referrals screen immediately: Total points `100`, tabs (`Your code`, `Användare (0)`, `Add code`), referral code shown, Copy/Share actions. The earlier indefinite "Loading referral data…" state did not recur.
- **Wallet with online payments disabled:** showed `100 poäng`, daily rewards, Earn/Transfer actions, recent activity, and a "Köp poäng" unavailable notice instead of paid top-up tiers.
- **Booking payment picker with online payments disabled:** Taxi screen showed only `Cash on pickup` and `Points (prepaid)`, plus `Online payments are temporarily unavailable. Please pay in cash or use points.` Card and combined options were absent; `Book taxi` remained available.
- **Navigation/orders:** Home live departures, Services, Profile, My bookings ("No bookings yet"), and My Trips (departure list) worked on the first run; staging order queries returned 0 taxi/container/shipping/move orders.
- **Profile preservation:** Profile showed `Tester`, `Standard Member`, and all existing actions. Test Sanity user doc stayed `points: 100`, `isAdmin: null`.
- **Session handling:** force-stop + relaunch restored the signed-in Home screen directly. Sign out returned to onboarding. Test-account sessions were revoked after testing; active sessions after cleanup: 0.
- **Server gateway compatibility:** the app used staging `https://staging-api.tunisiskamegaservices.pp.ua`, authenticated gateway headers, and server-side wallet/profile routes. No Sanity, Stripe, or Clerk secret value is embedded in the staging HBC bundles (the public Stripe publishable key is present by design).
- **Test data cleanup:** no server-only docs (`authIdentity`, `paymentRecord`, `recoveryCode`, `webhookEvent`, `stripeSession`) were left in Sanity (count 0).

### iOS (iPhone 17 Pro simulator, iOS 26.4, staging services)
- **Native build:** Release simulator build of commit `98cca87` succeeded with pods; app bundle id `com.alcatrazdev.tunisiskaservices.preview`, version `1.0.7`, build `1`.
- **Live Activity extension:** `com.alcatrazdev.tunisiskaservices.preview.NextDeparture` widget extension was embedded in the built app.
- **Startup:** replacing `main.jsbundle` with the v2 staging HBC, disabling `EXPO_UPDATES`, and ad-hoc signing launched the app to onboarding. Logs showed `expo-updates explicitly disabled` and queries to the staging API and Clerk development environment.
- **Deep link:** `simctl openurl` produced the iOS "Open in Tunisiska Mega Preview?" confirmation dialog; the interactive Open action was not accepted by automation, so navigation beyond onboarding was not exercised on iOS.
- **Interactive authentication and profile (2026-12-29):** the owner signed in manually to the isolated Clerk Development test account. Profile displayed `Tester`, `Standard Member`, and all actions (My Shipments, My Trips, Notifications, Language, Help & Support, Appearance, Widgets & Dynamic Island, Sign out, Delete account).
- **Wallet:** showed `100 poäng`, daily rewards, Earn points/Transfer points, and the notice `Buying points online is temporarily unavailable. You can still earn and use points.` No paid top-up tiers appeared.
- **Referrals:** loaded immediately with Total points `100`, Total 0/Active 0/Pending 0/Completed 0, tabs `Your code`, `Användare (0)`, `Add code`, referral code, Copy code and Share.
- **Disabled-payment UI:** the Taxi payment picker showed only `Cash on pickup` and `Points (prepaid)` plus `Online payments are temporarily unavailable. Please pay in cash or use points.` Card and Combined were absent.
- **Cash booking:** taxi booking for 657 SEK (pickup Stockholm, destination Arlanda, scheduled 30/12/2026 05:07) succeeded with `Booking confirmed`. Staging query confirmed 1 `taxiOrder` with `paymentMethod: "cash"` (order `Mj9vCOyaZbDozZhOkltZca`) and wallet points unchanged at 100.
- **Points booking — blocked:** selecting `Points (prepaid)` opened the points field and matching UI, but submission failed with `Payment failed: Payment could not be completed. Please try again.` No points order was created; staging wallet remained 100 points. A full points booking requires 6570 points (657 SEK × 10), and the isolated test account has 100 points with online top-up disabled.
- **Session persistence:** force-terminating and relaunching the preview app restored the signed-in Home screen without a sign-in prompt; the Live Activity updated again to `active`.
- **Live Activity activation:** ActivityKit logged `NextDepartureAttributes` activity `64D089D9-4C15-4F2B-8317-B96D81947A32` state `active`; the Dynamic Island showed the orange truck and `07:00`. The Widgets & Dynamic Island guide screen opened and showed `Widgets and Live Activities are available` with the scheduled preview and Lock Screen family entry. A lock-screen capture itself was not taken.
- **Sign-out:** Profile → Sign out → confirmation dialog → Sign out returned the app to the Sign-in / Welcome back screen. No credentials or production actions were performed.
- **iOS interactive defects observed:**
  1. The Taxi payment picker reported `60 points` available while the wallet screen and staging wallet returned `100 points`; the picker appears to read Clerk `unsafeMetadata.points` instead of the authoritative wallet value.
  2. On points submission, the UI total reflected entered points (657 SEK, or lower when points were typed) but `processPayment("points", totalPrice)` requested the full `totalPrice × 10` points. With 100 points this failed.
  3. The specific `Not enough points` alert with the `Top up points` action was immediately replaced by the generic `Payment failed` alert, so the user never sees the reason or top-up option.

## 3. Defect status

**iOS interactive verification — completed with one blocked flow (superseded by section 5).** Profile, wallet, referrals, disabled-payment UI, cash booking, session persistence, Live Activity activation, and sign-out passed on the iPhone 17 Pro simulator. The earlier points flow defects were fixed in the candidate; the final successful points evidence on both platforms is in section 5. Test data created during the earlier run: one staging cash taxi order for the isolated test user. No production deploy, user migration, credential rotation, OTA publication, or Stripe access occurred.

**Referral screen stays on loading spinner — fixed in candidate and retested.**
Cause addressed: `loadReferralData` depended on `user` and `getToken` identities and recreated its effect, while each load set a fresh stats object. The callback now uses stable refs, an effect dependency on `user?.id`, a guarded catch/alert, and a 15-second fetch timeout in `pointsApi`. The rebuilt Android staging bundle loaded the Referrals screen successfully.

## 4. Scope and remaining blockers

- **Stripe:** removed from Clerk migration release blockers by owner direction. Online card payment and paid wallet top-up are disabled in the candidate UI and backend; the local server returns HTTP 503 `ONLINE_PAYMENTS_DISABLED` for payment-session endpoints and HTTP 401 for unauthenticated wallet/confirmation endpoints. Stripe reactivation and credential security are a separate future client task (`docs/STRIPE-SECURITY-REMEDIATION.md`). No Stripe account access or credential action was taken after the clarification.
- **Clerk support and dedicated OAuth/Apple accounts:** Clerk support requires owner access (contact URL `https://clerk.com/contact/support`); dedicated Google/Apple test accounts are still unavailable, so OAuth and Apple Private Relay tests were not run.
- **Physical devices:** only emulator/simulator testing was performed.
- **Production deployment and OTA:** still blocked on explicit approval; Sanity token containment remains the urgent security decision (`docs/SANITY-TOKEN-CONTAINMENT.md`). Prepared separated runbooks are in `docs/RELEASE-OPERATIONS.md`; public-record exposure assessment is in `docs/SANITY-PUBLIC-DATA-PROTECTION.md`.

## 5. Final quote integrity and points-booking verification (v5)

### Discrepancy conclusion
- The earlier 5050 points / 505 SEK and 6570 points / 657 SEK values came from two different test bookings, not one booking changing price. The 05:55 booking used the original night surcharge (before 06:00, x1.3), giving 657 SEK / 6570 points. The 06:10 booking used the original daytime rule, giving 505 SEK / 5050 points. Both matched their respective displayed totals. Original pricing, discounts, conversion (10 points = 1 SEK), and rewards were not changed.
- The 581 SEK / 5810 points test bookings used the original weekday peak rule on 30/12/2026 at 07:07-07:08 (x1.15); the server quote, UI, payment, order, wallet, and transaction all matched.

### Server-authorized quote and reconfirmation
- `POST /api/booking/quote` signs a short-lived quote with the original taxi pricing rules, including booking-local timezone offset.
- `POST /api/wallet/spend` validates the optional quote id, service, amount and points; tampered, expired, or mismatched quotes are rejected (`QUOTE_INVALID`, `QUOTE_EXPIRED`, `QUOTE_MISMATCH`).
- API checks passed: 05:55 -> 657/6570; 06:10 -> 505/5050; weekday 07:20 -> 581/5810; round trip -> 910/9100; amount mismatch -> 409; points mismatch -> 409; tampered quote -> 409; valid quote with low balance -> 400 `INSUFFICIENT_POINTS` with required points.
- The client requests a fresh quote before submit and shows a `Price updated` confirm/cancel alert if the amount or points changed. The server mismatch rejection was tested through the API; the device reconfirmation alert itself was not induced in the UI.
- A request-loop bug in the quote and wallet effects was found during the native run (`getToken` in dependency arrays). It was fixed with a stable ref and fresh v5 staging bundles were installed for the final tests.

### Independent final points bookings (isolated staging)
- **Android 1.0.6 preview (v5 HBC `entry-8b37fd31059eab22f62df5785b9a1d54.hbc`):** displayed `Points (prepaid) — This booking costs 5810 points (581 SEK)`, balance 12000, Total 581 SEK. Booking succeeded with `Booking confirmed`. Order `0rVnxlI0gwzxUcVwmUj1S4`: `paymentMethod: "points"`, `totalPrice: 581`, `pointsUsed: 5810`, scheduled `2026-12-30T06:07:00.000Z`. Wallet moved 12000 -> 6190 with transaction `spent 5810 Taxibokning med poäng`.
- **iOS 1.0.7 preview (v5 HBC `entry-5efd90a68b8bedb97c24095d4e1435b3.hbc`):** displayed `Points (prepaid) — This booking costs 5810 points (581 SEK)`, balance 12000, Total 581 SEK. Booking succeeded with `Booking confirmed`. Order `XsNqCcrEX8alScs5ljD2Ld`: `paymentMethod: "points"`, `totalPrice: 581`, `pointsUsed: 5810`, scheduled `2026-12-30T06:08:00.000Z`. Wallet moved 6190 -> 380 with transaction `spent 5810 Taxibokning med poäng`.
- **Cleanup:** both test orders were deleted. Sanity user doc `JKcSdXPzs8e4Uz2HZDS6Rf` was restored to `points: 100` with `transactions` unset; Clerk unsafe metadata was restored to the captured snapshot; all active test-account sessions were revoked (active sessions 0). The temporary untracked `modules/tunisiska-live-activity/android/build/` artifacts were excluded/removed from the uncommitted scope; tracked baseline files were restored unchanged.

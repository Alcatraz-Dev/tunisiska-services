# Stripe — disabled for this release; separate future client task

**Status:** 2026-12-29, updated after owner clarification. Local preparation only. No credential was created, changed, or revoked. Nothing was deployed or published.

## 1. Current release policy (confirmed by owner)

- Tunisiska Mega Services belongs to the client. The Stripe account also belongs to the client; this project team cannot access it.
- Stripe has never processed customer payments. Customers pay in cash today.
- **Stripe verification is not a Clerk migration release blocker.** Remove it from migration gates.
- **Do not access, modify, rotate, or create credentials in the client's Stripe account.**
- Online card payment and paid wallet top-up are temporarily disabled in the candidate application and backend.
- Cash booking flows, wallet points, daily rewards, referrals, points transfers, customer balances, and existing payment records stay intact.
- Stripe code and server integration are preserved for a future reactivation task. Reactivation and credential security are a separate future task that needs the client's involvement and explicit approval.

## 2. What is disabled now

- Client flag: `app/config/onlinePayments.ts`
  - `EXPO_PUBLIC_ONLINE_PAYMENTS_ENABLED` controls the UI. It is treated as enabled only when the value is exactly `"true"`; the default is **disabled**.
  - With the flag off:
    - Wallet no longer shows paid top-up tiers. It shows a notice that online purchase of points is unavailable. Points, rewards, earning, transfer, and history remain.
    - Booking payment pickers show only **Cash** and **Points**. Card and combined card+points options are hidden, with a clear notice that online payments are unavailable.
    - Service payment handlers reject `stripe` and `combined` paths with an unavailable alert. Cash and points-only paths are unchanged.
    - `PaymentStripeJS` returns no UI and cannot start checkout when disabled. The component and Stripe API calls are kept for reactivation.
- Server flag: `ONLINE_PAYMENTS_ENABLED` in `server.mjs`
  - Enabled only when `ONLINE_PAYMENTS_ENABLED=true`; default is **disabled**.
  - The server starts without a Stripe key when disabled; the Stripe client is not initialized.
  - Disabled endpoints return HTTP **503** with JSON:
    `{ "error": "Online payments are temporarily unavailable.", "code": "ONLINE_PAYMENTS_DISABLED" }`
  - Disabled endpoints:
    - `POST /payment-sheet`
    - `POST /create-checkout-session`
    - `POST /api/wallet/confirm-stripe-purchase` (still behind `requireAuth`; unauthenticated request returns HTTP 401 first)
  - Existing authentication checks are preserved. No payment record or financial data was deleted or changed.
  - The local server smoke test returned HTTP 503 for the two payment-session endpoints and HTTP 401 for unauthenticated wallet/confirmation endpoints.
- Staging native verification (rebuilt staging bundle on the Android 1.0.6 baseline):
  - Wallet rendered the preserved `100 poäng` balance and rewards, with the top-up section replaced by the unavailable notice.
  - Taxi booking rendered cash and points only, plus the unavailable notice; no card or combined option was shown.
  - No Stripe endpoint was called from the app during this check.

## 3. Historical findings (read-only checks before the ownership clarification)

These facts are kept for the future client-led task. No further Stripe account access will be made by this team.

- The Stripe live secret key variable was committed in `.env.production` and is present in local `.env` / `.env.production` under `EXPO_PUBLIC_STRIPE_SECRET_KEY`.
- A read-only `GET /v1/account` call with the local value returned HTTP 401 `api_key_expired`. No live account events or logs could be read with it.
- The current Stripe secret appeared once in Git history (`.env.production`, `eas.json`, `server.mjs`). It was not found in the recovered native bundles.
- No Stripe webhook signing secret was found in the recovered bundles.
- Candidate HBC bundles built after the code changes contain no Stripe secret; they still reference the public publishable key by design.
- Production Vercel environment had `STRIPE_SECRET_KEY` and `EXPO_PUBLIC_STRIPE_SECRET_KEY` set to the same expired `sk_live_...` value, plus missing server-only Clerk/Sanity/recovery variables. These are recorded in `docs/SANITY-TOKEN-CONTAINMENT.md`; do not change Stripe values as part of the Sanity containment work.
- The Stripe Dashboard login tab opened earlier should be closed by the owner; no sign-in or further inspection is requested.

## 4. Separate future reactivation task (client-led, not started)

This task requires the client's involvement. Do not start it without the client's explicit approval and access arrangement.

1. **Client confirms account ownership and access path.** The client decides whether to keep, replace, or retire the account and how this team may access it.
2. **Credential security:** client reviews API keys and webhook endpoints for unexpected activity; creates or rotates keys on the client side if needed; keeps secrets only in server-side environment variables, never `EXPO_PUBLIC_*`, `eas.json`, app config, or client bundles.
3. **Test Mode regression:** the client provides an isolated test-mode key and approves test transactions before any live-mode change. Verify checkout, confirmation, wallet crediting, idempotency, failure/cancel handling, and cash/points coexistence.
4. **Code reactivation:** set server `ONLINE_PAYMENTS_ENABLED=true` and, only in the approved client release, `EXPO_PUBLIC_ONLINE_PAYMENTS_ENABLED=true`; deploy the backend with approval; verify the patched server secret handling; run Test Mode; then approve live mode.
5. **Production cleanup (separate approval):** remove expired public-prefixed Stripe secret values from local env files and deployment settings; do not rewrite Git history without a separate decision.
6. **Record reactivation state and rollback:** keep the disabled default as the safe fallback until the client's checkout is verified.

## 5. Files and verification

- Client flag and messages: `app/config/onlinePayments.ts`
- UI guards: `app/components/booking/BookingKit.tsx`, `app/components/PaymentStripeJS.tsx`, `app/(home)/profile/wallet/index.tsx`, and service booking screens under `app/(home)/services/`.
- Server guards: `server.mjs` (`ONLINE_PAYMENTS_ENABLED`, `sendOnlinePaymentsUnavailable`).
- Native retest results: `docs/NATIVE-COMPATIBILITY-TESTS.md`.

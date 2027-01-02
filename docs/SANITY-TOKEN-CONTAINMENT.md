# Sanity token exposure — containment and revocation procedure (urgent)

**Status:** 2026-12-29. Verified findings and prepared procedure only. No token was created, changed, or revoked. No production deployment happened. No secret value is printed here.

## 1. Verified token scope and dataset access

- Token identity (read-only `GET /v1/users/me`): Sanity robot user `pen4GtuRq`, name `Editor (Robot)`, provider `sanity-token`, role **`write`**. Created 2025-09-25.
- Project membership: robot member `pen4GtuRq` has project role `write` on project `ci4uj541` (Tunisiska Services).
- Management capabilities are limited: `GET /v1/projects/ci4uj541/tokens` returned **HTTP 401 `missing_grant`** (`sanity.project.tokens/read`). The token cannot list/create API tokens or manage project members/settings.
- Dataset `production`: `aclMode: public`, `writeAccess: readWrite`. Anonymous queries work (for example `count(*[_type == "users"])` returned 90). Writes require the token.
- The same token value is in Vercel Production as `EXPO_PUBLIC_SANITY_TOKEN` (hash comparison confirmed; value not printed). That means the production backend gateway is also using the exposed token.
- **Important:** a public read sent with an invalid/revoked `Authorization: Bearer` header returned **HTTP 401 `Session not found` (`SIO-401-ANF`)**. The token is not simply ignored when revoked.

## 2. Dataset change audit and backup

- Sanity API history/audit endpoints returned 404 with this token. The project has `activityFeedEnabled: true` and `maxRetentionDays: 3`; the activity feed was not available through the API. No per-request audit log was accessible.
- Compared the fresh 2026-12-29 export with the 2026-12-28 backup:
  - `users`: 90 in both; admins **3** in both; users with points **11** in both; total points **10,440** in both; 0 documents with transactions/referrals.
  - Changed user documents: 3 (`_rev`/`pushUpdatedAt` only; points unchanged 100 → 100 and 1030 → 1030; one admin unchanged). No admin, points, or wallet change.
  - Added: 2 `friendRequest` documents. Removed: none.
  - Server-only document types (`authIdentity`, `identityGuard`, `recoveryCode`, `recoveryState`, `recoveryAudit`): 0.
- No suspicious mutation was observed between the two backups. Earlier changes before 2026-12-28 cannot be reconstructed from the available API history; any write-role token holder could also have read public data (already public) or reverted changes.
- **Fresh secure backup (verified):**
  - Path: `~/.tunisiska-secure-backups/sanity/2026-12-29/sanity-production-export-2026-12-29.ndjson`
  - Size: 172,774 bytes; lines: 172; SHA-256: `fa46f37331ee2563cd196c1b97f82f466e225a688ceada4f4068b46bffe07560`
  - Directory mode 700, file mode 600.

## 3. Feature impact if the old token is revoked

Old live native bundles (**Android build 21 / runtime 1.0.6** and **iOS build 39 / runtime 1.0.7**) embed the token and configure `@sanity/client` with it. At those commits, native platforms talk to Sanity directly with the token; only web used the gateway.

Because a revoked token produces HTTP 401 even for public reads, **all Sanity-backed data in the old native apps will fail** until users receive an updated client (OTA or store build):

- Startup/home CMS content: announcements, live status, shipping/container schedules, footer, terms, policy, help/support content.
- Authentication/profile bootstrap and profile updates (`app/hooks/useQuery.ts`, personal information).
- Push token registration.
- Wallet, daily rewards, points transactions, points transfer, referral code/referral rewards.
- Friend requests and friend points.
- Order flows: shipping, taxi, move, move-cleaning, container shipping (create and update).
- Driver toggle.
- Admin content/forms, notification uploads/creation, support replies, history/status changes, WhatsApp settings, broadcast notifications.

Old web builds that route through the server gateway continue only if the gateway is healthy and configured with the new token. New candidate bundles route all platforms through the authenticated gateway and do not contain the Sanity token.

## 4. Authenticated gateway verification

Verified on the isolated staging backend (`https://staging-api.tunisiskamegaservices.pp.ua`), using the dedicated Development test account and a short-lived Clerk session that was revoked after the tests:

| Check | Result |
|---|---|
| Public Sanity query through gateway, no auth | HTTP 200 |
| Sanity mutation with no auth | HTTP 401 `Authentication required for Sanity mutations` |
| Patch own `points` | HTTP 403 `Field points is managed by the server` |
| Patch own `isAdmin` | HTTP 403 `Field isAdmin is managed by the server` |
| Patch own `clerkId` | HTTP 403 `Field isAdmin is managed by the server` (`clerkId`) |
| Create server-only `authIdentity` | HTTP 403 `This content is managed by the server` |
| Create admin-only `announcement` | HTTP 403 `Administrator access required for this content` |
| Query-based patch | HTTP 403 `Query-based mutations are not allowed` |
| Patch another user's document | HTTP 403 `Cannot modify another user's record` |
| Create + delete own isolated `gatewayTest` document | HTTP 200 both; 0 leftover documents |
| Own document after denied writes | `points: 100`, `isAdmin: null` (unchanged) |
| `GET /api/wallet` | HTTP 200, 100 points |
| `POST /api/users/ensure` | HTTP 200, `userDocumentCount: 1` (no duplicate) |
| `GET /api/recovery/status` | HTTP 200, canonical ID matched the test user |

**Production is NOT running this code.** Verified read-only/cleanup probes against `https://tunisiska-services.vercel.app`:

- `POST /api/sanity/v2021-06-07/data/mutate/production` with no auth was forwarded to Sanity. A probe document `authIdentity-probe-x` was created; it was deleted immediately and verified gone (server-only docs count back to 0). This confirms an unauthenticated write proxy in production.
- `GET /sanity/export` with no auth returned **HTTP 200** with dataset data. No dataset content was printed or saved.
- `GET /api/recovery/status`, `GET /api/wallet`, `POST /api/users/ensure`, `POST /api/admin/sanity-upload` all returned **404**. Production runs an older `server.mjs` without the new auth, recovery, and gateway protections.

## 5. Emergency containment procedure (requires explicit owner approval)

The current combined exposure is severe: anyone can call the production `/sanity/export` and `/api/sanity` endpoints without authentication, and anyone with the embedded token can write directly to Sanity. Containment should not wait for the Clerk migration.

1. **Create a fresh Sanity token (approval: credential creation).** In Sanity Dashboard → project `ci4uj541` → API → Tokens, create a new robot token with the minimum role needed for gateway writes (`write`). Never put it in `EXPO_PUBLIC_*`, `app.config.js`, `eas.json`, or any client bundle.
2. **Fix Vercel Production environment (approval: production env change).** Current production env is missing required server variables:
   - Add `SANITY_API_TOKEN` = new token; remove `EXPO_PUBLIC_SANITY_TOKEN` (or leave unused only after confirming no code reads it).
   - Add `CLERK_PROD_SECRET_KEY` (`sk_live_...` from Clerk Production) and remove `EXPO_PUBLIC_CLERK_SECRET_KEY` (`sk_test_...` is currently in production env!). Add `CLERK_DEV_SECRET_KEY` (`sk_test_...`) and `CLERK_DEV_PUBLISHABLE_KEY` (`pk_test_...`) for legacy recovery, and `CLERK_PROD_PUBLISHABLE_KEY` (`pk_live_...`) as needed.
   - Add `RECOVERY_CODE_PEPPER` (high-entropy secret) and the Clerk webhook signing secrets (`CLERK_PROD_WEBHOOK_SIGNING_SECRET`, optionally `CLERK_DEV_WEBHOOK_SIGNING_SECRET`).
   - **Do not change Stripe credentials or account access in this containment.** Stripe belongs to the client and is not used for customer payments. The candidate app/server disable online payment and paid top-up by default (`ONLINE_PAYMENTS_ENABLED` unset/false). Stripe reactivation is a separate future client task; see `docs/STRIPE-SECURITY-REMEDIATION.md`.
   - Optionally set `CORS_ALLOWED_ORIGINS` and `PUBLIC_SERVER_URL`/`SERVER_PUBLIC_URL`.
3. **Deploy the patched `server.mjs` (approval: production deployment).** Verify after deploy:
   - `GET /health` → 200.
   - `POST /api/sanity/v2021-06-07/data/mutate/production` with no auth → 401.
   - `GET /sanity/export` with no auth → 401.
   - `GET /api/recovery/status` / `GET /api/wallet` / `POST /api/users/ensure` with no auth → 401.
   - Public reads through gateway work; authenticated test account works; unauthorized mutations are refused.
4. **Revoke the old Sanity token (approval: credential revocation).** In Sanity Dashboard, revoke/delete the `Editor (Robot)` token `pen4GtuRq` after the new gateway is verified. Expect old live native apps (Android 21 / iOS 39) to lose Sanity reads and writes immediately because they still send the old token and receive HTTP 401.
5. **Publish the gateway client update (separate approval: OTA/store).** The prepared OTA candidates/runtime-compatible clients route all platforms through `/api/sanity` with no embedded Sanity token. Until users update, old installed apps will show failures/empty data. Old web build continues through the gateway if it is served the new token-backed server.
6. **Leave Stripe credentials and account data untouched.** Online payments stay disabled in the candidate until a separate client-led reactivation task. Remove only non-Stripe `EXPO_PUBLIC_*SECRET*` values when approved; keep server-only names.
7. **Monitor and verify:** re-export Sanity after rotation, compare admins/points/orders, review Vercel logs and Stripe/Clerk logs for anomalies.

## 6. Risk vs temporary interruption

- **Risk of waiting:** unauthenticated production export exposes all customer profile fields (including emails, push tokens, orders); unauthenticated gateway mutation plus the exposed write token can alter points, orders, admin content, or identity/recovery records. This is an active data breach and integrity risk.
- **Cost of containment:** revoking the old token immediately breaks Sanity data for every user on the currently published native apps until they install the updated client. Deploying the patched backend alone fixes the unauthenticated endpoints, but does not remove the direct-token risk; rotating the token is required for full containment, and that causes the old-client interruption until OTA/new builds reach users.
- **Recommended order:** create a new Sanity token and fix the non-Stripe production env → deploy patched server → verify → revoke the old Sanity token → publish the client update as soon as approved. If the owner needs to minimize interruption, publish the client update first and pick a short monitoring window before revocation, but do not delay containment for the Clerk migration. Stripe is not part of this order.

## 7. Additional read-protection requirement (added 2026-12-29)

- The dataset is public-read and the patched gateway currently forwards unauthenticated read queries with the server token, so closing mutations alone does not protect customer records. Before containment is called complete:
  1. set the dataset read access to private (gateway uses the server-only token), and
  2. add server-side read authorization so anonymous reads are limited to public CMS content and signed-in users can read only their own records, and
  3. verify anonymous `users`/orders/friend/WhatsApp reads are refused.
- Details and data inventory: `docs/SANITY-PUBLIC-DATA-PROTECTION.md`. Separated runbooks: `docs/RELEASE-OPERATIONS.md`.
- **Rollback rule:** never restore the old token `pen4GtuRq`, never redeploy the old unauthenticated endpoints, and never roll back to an old client bundle that embeds the token or bypasses the gateway. Use a forward fix.

## 8. Explicit approvals needed now

1. Create the replacement Sanity token — credential creation.
2. Update Vercel Production environment variables listed in §5.2 (Sanity/Clerk/recovery/webhook secrets; no Stripe changes).
3. Deploy the patched `server.mjs` to Vercel Production.
4. Revoke the old Sanity token `pen4GtuRq`.
5. Approve private-read/read-policy protection for customer records (see §7 and `docs/SANITY-PUBLIC-DATA-PROTECTION.md`).
6. Approve OTA publication or store update so old native clients move to the gateway (separate release approval). Stripe credentials remain untouched and are handled later with the client.

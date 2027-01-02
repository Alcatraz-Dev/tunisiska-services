# Sensitive Customer Records in the Public Sanity Dataset — Protection Assessment

**Status:** 2026-12-29. Assessment only. No dataset, token, endpoint, or production setting was changed. Counts come from the verified 2026-12-29 backup (`~/.tunisiska-secure-backups/sanity/2026-12-29/sanity-production-export-2026-12-29.ndjson`, SHA-256 `fa46f37331ee2563cd196c1b97f82f466e225a688ceada4f4068b46bffe07560`, mode `600`). No field values are printed in this document.

## 1. Current exposure (critical)

- The Sanity dataset `production` (project `ci4uj541`) has `aclMode: public` and `writeAccess: readWrite`. Anonymous queries can read every document type.
- The production backend exposes unauthenticated `/sanity/export` (returns the full dataset) and unauthenticated `/api/sanity` mutation forwarding.
- The old `write` token (`pen4GtuRq`) is embedded in old native bundles and in Vercel env. A holder can write to the dataset, change points/orders/content, or add identity/recovery records.
- The candidate gateway requires authentication for mutations and admin-only export, **but it forwards unauthenticated read queries to Sanity with the server token**. Anyone who knows the gateway URL can still read all document types anonymously through `/api/sanity`.
- Even after basic authentication, a signed-in non-admin user can send arbitrary GROQ queries to `/api/sanity` and read other customers' records, because reads are not filtered per user.

## 2. What sensitive data is in the dataset

| Document type | Count | Sensitive fields found | Risk |
| --- | --- | --- | --- |
| `users` | 90 | `email` (83), `phone` (1), `expoPushToken` (13), `clerkId` (90), `referralCode` (9), `points` (11), `isAdmin` (4), `isDriver` (2), `name`/`userName` (2), `driverLocation` (1), `pushPlatform` (13) | Customer contact data, device push tokens, identity mapping, wallet/admin flags |
| `taxiOrder` | 1 | `customerInfo` with `name`, `email`, `phone`; pickup/destination addresses; notes; scheduled date/time; payment method; points used; price | Customer travel details and contact data |
| `shippingOrder` | 1 | `customerInfo` with `name`, `email`, `phone`; pickup/delivery addresses; notes; package details; scheduled date/time; payment method; points used; price | Customer address and shipment details |
| `friendRequest` | 6 | `fromUserName`, `toUserName`, profile image URLs for 4–2 documents, points, status | User names, social graph, points |
| `whatsappAdmin` | 1 | `phone`, `code`, `codeExpiresAt`, `requestedAt` | Admin phone and a pairing/verification code |
| `whatsappSettings` | 1 | `allowAll`, `updatedAt` | Admin configuration |
| `notificationHistory` | 7 | `title`, `message`, `status`, `sentAt`, `imageUrl` | Broadcast/notification metadata |
| legacy `user` | 1 | `email`, `name`, `phone`, `password` | Legacy credential field that should not remain in the dataset |
| `sanity.imageAsset` / `sanity.fileAsset` | 27 / 6 | URLs, original filenames, metadata | Asset inventory (check for any customer uploads) |

Server-only document types (`authIdentity`, `identityGuard`, `recoveryCode`, `recoveryState`, `recoveryAudit`, payment records, webhook events, Stripe sessions) are currently **0** in the dataset.

## 3. What protection exists today

- Candidate client bundles built after the change contain no Sanity write token; they route Sanity traffic through `EXPO_PUBLIC_SERVER_URL/api/sanity`.
- The patched candidate server verifies Clerk sessions, blocks unauthenticated mutations, blocks mutation of server-managed user fields (`points`, `transactions`, `streak`, `lastRewardDate`, `referrals`, `referralBy`, `isAdmin`, `isDriver`, `clerkId`, `clerkProdId`), blocks cross-user mutations, blocks admin-only content from normal users, blocks query-based mutations, blocks server-only document types, and requires an authenticated admin for `/sanity/export`.
- Sanity server-only token is read from `SANITY_API_TOKEN` on the server; the old token is still active in production until containment.
- Secure backup files are mode `600` outside Git.

## 4. Gaps that remain

1. **Public dataset read:** anyone can query Sanity directly and collect all user/order/WhatsApp records without authentication.
2. **Exposed write token:** direct writes can modify points, orders, admin content, or identity/recovery records.
3. **Unauthenticated gateway reads:** the candidate gateway sends anonymous queries upstream with the server token, so the gateway itself is a read-exposure path.
4. **Cross-user reads after sign-in:** the gateway does not restrict which documents a normal authenticated user can query.
5. **Legacy password document:** one `user` document contains a `password` field; it must be removed after backup/approval if not needed.
6. **WhatsApp admin code/phone:** currently readable in the public dataset; treat as sensitive and rotate/verify if there is any sign of misuse.

## 5. Recommended protection (for Operation 1; not executed)

Apply in this order with owner approval:

1. **Create a server-only Sanity token and revoke `pen4GtuRq`** after the patched backend is verified.
2. **Make the dataset private-read.** Remove public unauthenticated query access (`aclMode` no longer public) and serve public CMS reads through the gateway with the server token. This stops direct anonymous Sanity queries while keeping the candidate gateway path working.
3. **Add a server-side read policy in `server.mjs`:**
   - public/anonymous reads only for CMS content types (for example `announcement`, `liveStatus`, `shippingSchedule`, `containerShippingSchedule`, `terms`, `policy`, `footer`, `helpSupport`, `notification`), with field projection to safe fields;
   - require a verified Clerk session for `users`, orders, `friendRequest`, wallet/points, `notificationHistory`, `whatsapp*`, and admin data;
   - non-admin users may read only their own `users`/order/friend records; block other users' `email`, `phone`, `expoPushToken`, `clerkId`, `driverLocation`, and all admin/WhatsApp data;
   - keep server-only recovery/identity types and `/sanity/export` admin-only.
4. **Remove or neutralize the legacy `user` document with `password`** after backup and approval; do not migrate its password into any client-readable store.
5. **Review WhatsApp admin `code`/`phone`**; if the pairing code is still live, invalidate/re-pair after the owner confirms.
6. **Keep the candidate client token-free** and verify built bundles contain no Sanity/Clerk/Stripe secrets (only public keys by design).

## 6. Verification tests to require after changes

- Anonymous direct Sanity query for `users`, `taxiOrder`, `shippingOrder`, `friendRequest`, `whatsappAdmin` → 401/403.
- Anonymous gateway query for customer/order types → 401/403; anonymous CMS content → 200.
- Old token read and write → HTTP 401 (`Session not found`).
- Unauthenticated `/sanity/export`, `/api/sanity` mutation, `/api/wallet`, `/api/users/ensure` → 401.
- Signed-in test account can read its own wallet/profile and create own allowed record.
- Signed-in test account cannot read another user's `email`/`expoPushToken`/orders or mutate another user.
- Admin account can export only with a valid admin session.
- Staging test suite and native smoke tests still pass; no PII appears in logs.

## 7. Boundary

This assessment does not authorize any change. It supports Operation 1 in `docs/RELEASE-OPERATIONS.md` and the procedure in `docs/SANITY-TOKEN-CONTAINMENT.md`. Do not print or export customer data during verification; report counts and status codes only.

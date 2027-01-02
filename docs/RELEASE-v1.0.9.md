# Release v1.0.9 production builds

## Version
- App version: `1.0.9`
- Runtime version: `1.0.9`
- Store builds: iOS build `44`, Android version code `26`
- Branch: `release/v1.0.9`
- Final tested source commit: `24df51a9950f1b1aa8459207e4f70d0787182901`
- Profile / channel: `production`

## OTA updates (runtime 1.0.9 only, both platforms, 100%)
All updates are JavaScript/TypeScript only and target runtime `1.0.9`.

### Latest OTA: stable admin verification (commit `24df51a`)
- Published: 2027-01-02T00:51:49.122Z
- Group ID: `fb9dd313-a2ae-4bdc-8bef-22cdaf316a43`
- iOS update ID: `01a2d3e1-a102-79c7-be42-b12ccf8d73e8`
- Android update ID: `01a2d3e1-a102-7343-b7f1-1f1918c69572`
- Changes: admin verification stays stable on foreground, retries and Clerk updates; the Invite Customers screen and draft are kept when returning from Contacts, SMS, WhatsApp or the share sheet; one guard owns the admin-route redirect.

### Previous OTA: contacts picker and Invite Customers redesign (commit `2b84acd`)
- Published: 2027-01-02T00:33:36Z
- Group ID: `6e8b7b04-ee46-4465-9c4d-a40322c533b9`
- iOS update ID: `01a2d3d0-f43b-7a06-9491-e9992479f63c`
- Android update ID: `01a2d3d0-f43b-7a07-9ff8-5e76d809daba`
- Changes: class-based expo-contacts picker (`Contact.presentPicker()` + `getDetails()`), redesigned Invite Customers screen, localized copy.

Runtime 1.0.8 is unchanged.

## Physical iPhone verification
- 2027-01-02: the latest OTA (`fb9dd313-a2ae-4bdc-8bef-22cdaf316a43`) was tested on a physical iPhone.
- Result: Admin Panel works correctly. Invite Customers works correctly. The unexpected Privacy Policy navigation is resolved.

## Automated checks
- `npx tsc --noEmit`: passed
- `node scripts/security/test-invite-customers.mjs`: 37/37 passed
- `node scripts/security/test-identity-resolution.mjs`: 26/26 passed
- `node scripts/security/test-recovery-visibility.mjs`: 5/5 passed
- `node scripts/security/test-sanity-read-policy.mjs`: 15/15 passed

## Store status
- Store submissions for v1.0.9 (iOS build 44, Android code 26) are in review.
- Public store versions remain 1.0.8 on App Store and Google Play.
- No new native builds, backend changes, OTA beyond the two above, or public release in this pass.
- PR #1 stays open; merging into `main` triggers the Vercel production deployment.

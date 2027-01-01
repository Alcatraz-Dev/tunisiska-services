# Release v1.0.9 production builds

## Version
- App version: `1.0.9`
- Runtime version: `1.0.9`
- iOS build number: `42`
- Android version code: `24`
- Git commit: `f2369a7`
- Branch: `release/v1.0.9`

## EAS builds
- iOS build ID: `0a3c36ff-b6d3-44a0-b7bd-a717940ffd47`
- iOS artifact: `https://expo.dev/artifacts/eas/N8xx4J_Wug-MjErcjb_-TZ0z2mf7i7RGZc4cEbQxKK0.ipa`
- Android build ID: `48a7ea1b-41c8-47f9-a39e-4e1dce5294bc`
- Android artifact: `https://expo.dev/artifacts/eas/J1XKfhymd8WM2c7zbwQT1oxuTz3q1p_VGUNK6aGNA3c.aab`
- Profile: `production`
- Channel: `production`
- Distribution: store

## Verified before build
- `npx tsc --noEmit`: passed
- `node scripts/security/test-identity-resolution.mjs`: 26/26 passed
- `node scripts/security/test-recovery-visibility.mjs`: 5/5 passed
- `node scripts/security/test-sanity-read-policy.mjs`: 15/15 passed
- `node scripts/security/audit-exposed-secrets.mjs`: EAS production env exposes only public keys
- iOS and Android bundles contain `AdminAccessProvider` and `recoveryStatusStore`
- No real `sk_live_`, `sk_test_`, or Sanity token values found in either bundle

## Interactive device testing
- Not run in this pass: no physical iPhone or Android device is connected.
- Do not submit until five consecutive cold starts pass on a physical device.

## Submission
- Not submitted in this pass.
- After device verification, submit with:
  - `npx eas-cli submit --profile production --platform ios --id 0a3c36ff-b6d3-44a0-b7bd-a717940ffd47`
  - `npx eas-cli submit --profile production --platform android --id 48a7ea1b-41c8-47f9-a39e-4e1dce5294bc`

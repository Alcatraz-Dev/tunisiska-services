#!/usr/bin/env node
/**
 * Isolated tests for Account Recovery visibility in Settings.
 * No network, Clerk, or Sanity access.
 * Run: node scripts/security/test-recovery-visibility.mjs
 */
import assert from "node:assert/strict";
import { isRecoveryVisible } from "../../app/utils/recoveryVisibility.ts";

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
};

check("hidden for genuinely new users", () => {
  assert.equal(isRecoveryVisible({ identityStatus: "new_user" }), false);
  assert.equal(isRecoveryVisible({ identityStatus: "new_relay_confirmed" }), false);
});

check("hidden for successfully linked or resolved accounts", () => {
  for (const identityStatus of [
    "linked",
    "linked_prod_id",
    "linked_verified_email",
    "imported_external_id",
  ]) {
    assert.equal(isRecoveryVisible({ identityStatus }), false);
  }
  assert.equal(isRecoveryVisible({ identityStatus: "recovery_required", linked: true }), false);
});

check("visible for legacy recovery and unresolved Apple Private Relay accounts", () => {
  assert.equal(isRecoveryVisible({ identityStatus: "recovery_required" }), true);
  assert.equal(isRecoveryVisible({ identityStatus: "owner_assisted_required" }), true);
});

check("visible when identity status is missing or unknown", () => {
  assert.equal(isRecoveryVisible({ identityStatus: "unknown" }), true);
  assert.equal(isRecoveryVisible({ identityStatus: "" }), true);
  assert.equal(isRecoveryVisible({}), true);
});

check("hidden when status is not available yet", () => {
  assert.equal(isRecoveryVisible(null), false);
  assert.equal(isRecoveryVisible(undefined), false);
});

console.log(`${passed}/${passed} checks passed`);

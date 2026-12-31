#!/usr/bin/env node
/**
 * Isolated fixture tests for identity resolution and profile creation.
 * No network, Clerk, or Sanity access. Run: node scripts/security/test-identity-resolution.mjs
 */
import assert from "node:assert/strict";
import {
  CanonicalProfileError,
  canUseSelfServiceRecovery,
  ensureSanityUserDoc,
  getSanityUserDocs,
  getVerifiedPrimaryEmail,
  isAdminFromUserDocs,
  resolveCanonicalForClerkUser,
} from "../../identityResolution.mjs";

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
};
const checkAsync = async (name, fn) => {
  await fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
};

function clerkUser({ id = "user_prod_1", email = "user@example.com", verified = true, relay = false } = {}) {
  const address = relay ? "abc123@privaterelay.appleid.com" : email;
  return {
    id,
    primaryEmailAddressId: "email_1",
    emailAddresses: [
      {
        id: "email_1",
        emailAddress: address,
        verification: { status: verified ? "verified" : "unverified" },
      },
    ],
  };
}

function fakeSanity(initialDocs = []) {
  const docs = new Map(initialDocs.map((doc) => [doc._id, { ...doc }]));
  const logs = { patches: [], creates: [] };
  return {
    docs,
    logs,
    async fetch(query, params = {}) {
      if (query.includes("_id == $docId")) {
        const doc = docs.get(params.docId);
        return doc ? { ...doc } : null;
      }
      if (query.includes("clerkProdId == $p")) {
        return [...docs.values()].filter((doc) => doc.clerkProdId === params.p);
      }
      if (query.includes("relayNewConfirmed == true")) {
        return [...docs.values()].filter(
          (doc) => doc.clerkId === params.p && doc.relayNewConfirmed === true,
        );
      }
      if (query.includes("lower(email) == $email")) {
        return [...docs.values()].filter(
          (doc) => String(doc.email || "").trim().toLowerCase() === params.email,
        );
      }
      if (query.includes("(clerkId == $id || clerkProdId == $id)")) {
        return [...docs.values()].filter(
          (doc) =>
            doc.recoveryPlaceholder !== true &&
            (doc.clerkId === params.id || doc.clerkProdId === params.id),
        );
      }
      if (query.includes("clerkId == $c || clerkProdId == $c")) {
        return [...docs.values()].filter(
          (doc) => doc.clerkId === params.c || doc.clerkProdId === params.c,
        );
      }
      return [];
    },
    patch(id) {
      let pending = {};
      return {
        set(patch) {
          pending = patch;
          return this;
        },
        async commit() {
          const doc = docs.get(id);
          if (doc) Object.assign(doc, pending);
          logs.patches.push({ id, patch: pending });
          return docs.get(id) || null;
        },
      };
    },
    async createIfNotExists(doc) {
      if (docs.has(doc._id)) return docs.get(doc._id);
      logs.creates.push(doc);
      docs.set(doc._id, { ...doc });
      return doc;
    },
  };
}

const deps = (sanity, overrides = {}) => ({
  client: sanity,
  instanceId: "production",
  clerkUser: clerkUser(),
  fallbackUserId: "user_prod_1",
  getIdentityLink: async () => null,
  isProtectedRecoveryIdentity: () => false,
  verifyLegacyDevEmailOwnership: async () => true,
  ...overrides,
});

const run = async () => {
  await checkAsync("verified primary email is extracted; unverified is rejected", async () => {
    assert.equal(getVerifiedPrimaryEmail(clerkUser()), "user@example.com");
    assert.equal(getVerifiedPrimaryEmail(clerkUser({ verified: false })), "");
  });

  await checkAsync("linked identity returns canonical ID and exact canonical document ID", async () => {
    const sanity = fakeSanity();
    const result = await resolveCanonicalForClerkUser(
      deps(sanity, {
        getIdentityLink: async () => ({
          canonicalId: "user_dev_original",
          canonicalDocId: "canonical_doc_original",
        }),
      }),
    );
    assert.equal(result.canonicalUserId, "user_dev_original");
    assert.equal(result.canonicalDocId, "canonical_doc_original");
    assert.equal(result.identityStatus, "linked");
  });

  await checkAsync("imported external_id returns canonical ID", async () => {
    const sanity = fakeSanity();
    const user = { ...clerkUser(), externalId: "user_dev_original" };
    const result = await resolveCanonicalForClerkUser(deps(sanity, { clerkUser: user }));
    assert.equal(result.canonicalUserId, "user_dev_original");
    assert.equal(result.identityStatus, "imported_external_id");
  });

  await checkAsync("genuine new regular user gets new_user status", async () => {
    const sanity = fakeSanity();
    const result = await resolveCanonicalForClerkUser(deps(sanity));
    assert.equal(result.identityStatus, "new_user");
    assert.equal(result.canonicalUserId, "user_prod_1");
    assert.equal(sanity.logs.creates.length, 0);
  });

  await checkAsync("existing ordinary user links only after verified legacy email proof", async () => {
    const sanity = fakeSanity([
      { _id: "legacy_doc", _type: "users", clerkId: "user_dev_old", email: "user@example.com", isAdmin: false },
    ]);
    const result = await resolveCanonicalForClerkUser(deps(sanity));
    assert.equal(result.canonicalUserId, "user_dev_old");
    assert.equal(result.canonicalDocId, "legacy_doc");
    assert.equal(result.identityStatus, "linked_verified_email");
    assert.equal(sanity.docs.get("legacy_doc").clerkProdId, "user_prod_1");
  });

  await checkAsync("email match without verified legacy ownership is blocked", async () => {
    const sanity = fakeSanity([
      { _id: "legacy_doc", _type: "users", clerkId: "user_dev_old", email: "user@example.com", isAdmin: false },
    ]);
    const result = await resolveCanonicalForClerkUser(
      deps(sanity, { verifyLegacyDevEmailOwnership: async () => false }),
    );
    assert.equal(result.identityStatus, "owner_assisted_required");
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("unverified Production email never links to a legacy account", async () => {
    const sanity = fakeSanity([
      { _id: "legacy_doc", _type: "users", clerkId: "user_dev_old", email: "user@example.com", isAdmin: false },
    ]);
    const result = await resolveCanonicalForClerkUser(
      deps(sanity, { clerkUser: clerkUser({ verified: false }) }),
    );
    assert.equal(result.identityStatus, "new_user");
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("admin legacy account is blocked from automatic email linking", async () => {
    const sanity = fakeSanity([
      { _id: "legacy_admin", _type: "users", clerkId: "user_dev_admin", email: "user@example.com", isAdmin: true },
    ]);
    const result = await resolveCanonicalForClerkUser(deps(sanity));
    assert.equal(result.identityStatus, "owner_assisted_required");
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("protected account is blocked from automatic linking", async () => {
    const sanity = fakeSanity([
      { _id: "legacy_doc", _type: "users", clerkId: "user_dev_old", email: "user@example.com", isAdmin: false },
    ]);
    const result = await resolveCanonicalForClerkUser(
      deps(sanity, { isProtectedRecoveryIdentity: () => true }),
    );
    assert.equal(result.identityStatus, "owner_assisted_required");
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("duplicate legacy documents are ambiguous and blocked", async () => {
    const sanity = fakeSanity([
      { _id: "legacy_one", _type: "users", clerkId: "user_dev_old", email: "user@example.com", isAdmin: false },
      { _id: "legacy_two", _type: "users", clerkId: "user_dev_old", email: "user@example.com", isAdmin: false },
    ]);
    const result = await resolveCanonicalForClerkUser(deps(sanity));
    assert.equal(result.identityStatus, "owner_assisted_required");
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("multiple legacy Clerk IDs with same email are blocked", async () => {
    const sanity = fakeSanity([
      { _id: "legacy_one", _type: "users", clerkId: "user_dev_a", email: "user@example.com" },
      { _id: "legacy_two", _type: "users", clerkId: "user_dev_b", email: "user@example.com" },
    ]);
    const result = await resolveCanonicalForClerkUser(deps(sanity));
    assert.equal(result.identityStatus, "owner_assisted_required");
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("legacy doc already linked to another Production user is blocked", async () => {
    const sanity = fakeSanity([
      {
        _id: "legacy_doc",
        _type: "users",
        clerkId: "user_dev_old",
        clerkProdId: "user_prod_other",
        email: "user@example.com",
      },
    ]);
    const result = await resolveCanonicalForClerkUser(deps(sanity));
    assert.equal(result.identityStatus, "owner_assisted_required");
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("Apple Hide My Email never auto-links and stays recovery_required", async () => {
    const sanity = fakeSanity([
      { _id: "legacy_doc", _type: "users", clerkId: "user_dev_old", email: "user@example.com" },
    ]);
    const result = await resolveCanonicalForClerkUser(
      deps(sanity, { clerkUser: clerkUser({ relay: true }) }),
    );
    assert.equal(result.identityStatus, "recovery_required");
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("existing placeholder self docs are reused, not recreated", async () => {
    const sanity = fakeSanity([
      { _id: "legacy_doc", _type: "users", clerkId: "user_dev_old", email: "user@example.com", clerkProdId: "user_prod_1" },
    ]);
    const result = await ensureSanityUserDoc(sanity, "user_dev_old", clerkUser(), "linked_prod_id");
    assert.equal(result.primary._id, "legacy_doc");
    assert.equal(sanity.logs.creates.length, 0);
  });

  await checkAsync("relay profile creation requires explicit new-account confirmation", async () => {
    const sanity = fakeSanity();
    const relayUser = clerkUser({ id: "user_prod_relay", relay: true });
    await assert.rejects(
      () => ensureSanityUserDoc(sanity, "user_prod_relay", relayUser, "recovery_required"),
      (error) => error.code === "recovery_required" && error.statusCode === 409,
    );
    assert.equal(sanity.logs.creates.length, 0);
    const created = await ensureSanityUserDoc(sanity, "user_prod_relay", relayUser, "recovery_required", {
      allowNewRelayProfile: true,
    });
    assert.equal(created.primary._id, "users-user_prod_relay");
    assert.equal(created.canonicalDocId, "users-user_prod_relay");
    assert.equal(sanity.logs.creates.length, 1);
    assert.equal(sanity.docs.get("users-user_prod_relay").relayNewConfirmed, true);
    const nextRequest = await resolveCanonicalForClerkUser(
      deps(sanity, { clerkUser: relayUser }),
    );
    assert.equal(nextRequest.canonicalUserId, "user_prod_relay");
    assert.equal(nextRequest.identityStatus, "new_relay_confirmed");
  });

  await checkAsync("owner-assisted accounts stay blocked even with relay flag", async () => {
    const sanity = fakeSanity();
    await assert.rejects(
      () =>
        ensureSanityUserDoc(sanity, "user_prod_admin", clerkUser({ relay: true }), "owner_assisted_required", {
          allowNewRelayProfile: true,
        }),
      (error) => error.code === "owner_assisted_required" && error.statusCode === 409,
    );
    assert.equal(sanity.logs.creates.length, 0);
  });

  await checkAsync("new regular user gets exactly one deterministic profile under concurrency", async () => {
    const sanity = fakeSanity();
    const user = clerkUser({ id: "user_prod_new" });
    const [a, b] = await Promise.all([
      ensureSanityUserDoc(sanity, "user_prod_new", user, "new_user"),
      ensureSanityUserDoc(sanity, "user_prod_new", user, "new_user"),
    ]);
    assert.equal(a.primary._id, "users-user_prod_new");
    assert.equal(b.primary._id, "users-user_prod_new");
    assert.equal(a.canonicalDocId, "users-user_prod_new");
    assert.equal(b.canonicalDocId, "users-user_prod_new");
    assert.equal(sanity.logs.creates.length, 1);
    assert.equal(sanity.docs.size, 1);
  });

  await checkAsync("admin requires the single non-placeholder canonical Sanity doc and non-blocked status", async () => {
    assert.equal(isAdminFromUserDocs([{ isAdmin: true }], "new_user"), true);
    assert.equal(isAdminFromUserDocs([{ isAdmin: true, recoveryPlaceholder: true }], "new_user"), false);
    assert.equal(isAdminFromUserDocs([{ isAdmin: true }], "owner_assisted_required"), false);
    assert.equal(isAdminFromUserDocs([{ isAdmin: true }], "recovery_required"), false);
    assert.equal(isAdminFromUserDocs([{ isAdmin: false }], "new_user"), false);
    assert.equal(
      isAdminFromUserDocs([{ _id: "Eiw57G9wlN7pMt4O6fAflh", isAdmin: false }, { _id: "HiUjQBQ9ExUpexm6nDarBy", isAdmin: true }], "linked"),
      false,
    );
    assert.equal(isAdminFromUserDocs([], "linked"), false);
  });

  const adminDocs = () => [
    {
      _id: "Eiw57G9wlN7pMt4O6fAflh",
      _type: "users",
      clerkId: "user_339AovfMXj9PKXi5FKBxwke9HSE",
      clerkProdId: "user_3OAZLx7zGMerENRGXTkBVR2o70d",
      isAdmin: true,
      points: 220,
      _updatedAt: "2026-12-31T03:02:32Z",
    },
    {
      _id: "HiUjQBQ9ExUpexm6nDarBy",
      _type: "users",
      clerkId: "user_339AovfMXj9PKXi5FKBxwke9HSE",
      clerkProdId: "user_conflicting_prod",
      isAdmin: true,
      points: 9999,
      _updatedAt: "2099-01-01T00:00:00Z",
    },
  ];
  const adminLink = async () => ({
    canonicalId: "user_339AovfMXj9PKXi5FKBxwke9HSE",
    canonicalDocId: "Eiw57G9wlN7pMt4O6fAflh",
  });

  await checkAsync("actual duplicate admin scenario: exact canonical doc wins regardless of points, isAdmin, date or conflicting clerkProdId", async () => {
    const sanity = fakeSanity(adminDocs());
    const resolution = await resolveCanonicalForClerkUser(
      deps(sanity, {
        clerkUser: clerkUser({ id: "user_3OAZLx7zGMerENRGXTkBVR2o70d" }),
        getIdentityLink: adminLink,
      }),
    );
    assert.equal(resolution.canonicalUserId, "user_339AovfMXj9PKXi5FKBxwke9HSE");
    assert.equal(resolution.canonicalDocId, "Eiw57G9wlN7pMt4O6fAflh");
    assert.equal(resolution.identityStatus, "linked");
    const result = await ensureSanityUserDoc(
      sanity,
      resolution.canonicalUserId,
      clerkUser({ id: "user_3OAZLx7zGMerENRGXTkBVR2o70d" }),
      resolution.identityStatus,
      { canonicalDocId: resolution.canonicalDocId },
    );
    assert.equal(result.primary._id, "Eiw57G9wlN7pMt4O6fAflh");
    assert.equal(result.primary.points, 220);
    assert.equal(result.primary.isAdmin, true);
    assert.equal(result.all.length, 1);
    assert.equal(sanity.docs.get("HiUjQBQ9ExUpexm6nDarBy").points, 9999);
    assert.equal(sanity.docs.get("HiUjQBQ9ExUpexm6nDarBy").isAdmin, true);
    assert.equal(sanity.logs.creates.length, 0);
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("duplicate with missing isAdmin and newer timestamp never wins; ambiguous fallback fails closed", async () => {
    const sanity = fakeSanity([
      {
        _id: "Eiw57G9wlN7pMt4O6fAflh",
        _type: "users",
        clerkId: "user_339AovfMXj9PKXi5FKBxwke9HSE",
        isAdmin: true,
        points: 220,
        _updatedAt: "2025-01-01T00:00:00Z",
      },
      {
        _id: "HiUjQBQ9ExUpexm6nDarBy",
        _type: "users",
        clerkId: "user_339AovfMXj9PKXi5FKBxwke9HSE",
        points: 0,
        _updatedAt: "2099-01-01T00:00:00Z",
      },
    ]);
    await assert.rejects(
      () => getSanityUserDocs(sanity, "user_339AovfMXj9PKXi5FKBxwke9HSE"),
      (error) => error instanceof CanonicalProfileError && error.code === "canonical_profile_ambiguous" && error.statusCode === 409,
    );
    await assert.rejects(
      () => ensureSanityUserDoc(sanity, "user_339AovfMXj9PKXi5FKBxwke9HSE", clerkUser({ id: "user_3OAZLx7zGMerENRGXTkBVR2o70d" }), "linked"),
      (error) => error.code === "canonical_profile_ambiguous",
    );
    assert.equal(sanity.logs.creates.length, 0);
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("linked mapping without canonicalDocId remains ambiguous and fails closed", async () => {
    const sanity = fakeSanity(adminDocs());
    const resolution = await resolveCanonicalForClerkUser(
      deps(sanity, {
        clerkUser: clerkUser({ id: "user_3OAZLx7zGMerENRGXTkBVR2o70d" }),
        getIdentityLink: async () => ({ canonicalId: "user_339AovfMXj9PKXi5FKBxwke9HSE" }),
      }),
    );
    assert.equal(resolution.canonicalDocId, null);
    await assert.rejects(
      () => ensureSanityUserDoc(sanity, resolution.canonicalUserId, clerkUser({ id: "user_3OAZLx7zGMerENRGXTkBVR2o70d" }), resolution.identityStatus),
      (error) => error.code === "canonical_profile_ambiguous",
    );
    assert.equal(sanity.logs.creates.length, 0);
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("conflicting clerkProdId values do not change exact canonical selection", async () => {
    const sanity = fakeSanity([
      ...adminDocs(),
      { _id: "S4wZiXFR988H3MV44kTTFA", _type: "users", clerkId: "user_3OAZLx7zGMerENRGXTkBVR2o70d", clerkProdId: "user_3OAZLx7zGMerENRGXTkBVR2o70d", isAdmin: true, points: 0 },
    ]);
    const docs = await getSanityUserDocs(sanity, "user_339AovfMXj9PKXi5FKBxwke9HSE", {
      canonicalDocId: "Eiw57G9wlN7pMt4O6fAflh",
    });
    assert.equal(docs.length, 1);
    assert.equal(docs[0]._id, "Eiw57G9wlN7pMt4O6fAflh");
    assert.equal(docs[0].clerkProdId, "user_3OAZLx7zGMerENRGXTkBVR2o70d");
    assert.equal(sanity.docs.get("HiUjQBQ9ExUpexm6nDarBy").clerkProdId, "user_conflicting_prod");
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("canonicalDocId placeholder, mismatch or missing doc fails closed", async () => {
    for (const [docs, docId, code] of [
      [[{ _id: "placeholder", _type: "users", clerkId: "user_canonical", recoveryPlaceholder: true }], "placeholder", "canonical_profile_placeholder"],
      [[{ _id: "other_owner", _type: "users", clerkId: "user_other" }], "other_owner", "canonical_profile_mismatch"],
      [[], "missing_doc", "canonical_profile_missing"],
    ]) {
      const sanity = fakeSanity(docs);
      await assert.rejects(
        () => ensureSanityUserDoc(sanity, "user_canonical", clerkUser({ id: "user_prod" }), "linked", { canonicalDocId: docId }),
        (error) => error.code === code,
      );
      assert.equal(sanity.logs.creates.length, 0);
      assert.equal(sanity.logs.patches.length, 0);
    }
  });

  await checkAsync("multiple legacy_prod_id docs without a link block owner-assisted, not pick", async () => {
    const sanity = fakeSanity(adminDocs().map((doc) => ({ ...doc, clerkProdId: "user_prod_admin" })));
    const result = await resolveCanonicalForClerkUser(
      deps(sanity, { clerkUser: clerkUser({ id: "user_prod_admin" }), getIdentityLink: async () => null }),
    );
    assert.equal(result.identityStatus, "owner_assisted_required");
    assert.equal(result.canonicalDocId, null);
    assert.equal(sanity.logs.patches.length, 0);
  });

  await checkAsync("placeholders are excluded from fallback selection", async () => {
    const sanity = fakeSanity([
      { _id: "canonical", _type: "users", clerkId: "user_dev", isAdmin: false },
      { _id: "placeholder", _type: "users", clerkId: "user_dev", recoveryPlaceholder: true, isAdmin: true },
    ]);
    const docs = await getSanityUserDocs(sanity, "user_dev");
    assert.equal(docs.length, 1);
    assert.equal(docs[0]._id, "canonical");
  });

  await checkAsync("self-service recovery is allowed only for unresolved legacy identities", async () => {
    assert.equal(canUseSelfServiceRecovery({ identityStatus: "recovery_required" }), true);
    assert.equal(canUseSelfServiceRecovery({ identityStatus: "owner_assisted_required" }), true);
    assert.equal(canUseSelfServiceRecovery({ identityStatus: "new_user" }), true);
    assert.equal(canUseSelfServiceRecovery({ identityStatus: "unknown" }), true);
    assert.equal(canUseSelfServiceRecovery({ identityStatus: "linked", linkedViaIdentityLink: true }), false);
    assert.equal(canUseSelfServiceRecovery({ identityStatus: "linked" }), false);
    assert.equal(canUseSelfServiceRecovery({ identityStatus: "linked_prod_id" }), false);
    assert.equal(canUseSelfServiceRecovery({ identityStatus: "linked_verified_email" }), false);
    assert.equal(canUseSelfServiceRecovery({ identityStatus: "imported_external_id" }), false);
    assert.equal(canUseSelfServiceRecovery({ identityStatus: "new_relay_confirmed" }), false);
  });

  console.log(`${passed}/${passed} checks passed`);
};

run().catch((error) => {
  console.error(error);
  process.exit(1);
});

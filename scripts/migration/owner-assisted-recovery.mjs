#!/usr/bin/env node
/**
 * Owner-assisted recovery link for a verified protected/admin account.
 *
 * This is an operator runbook script, not an app endpoint. It mirrors the
 * server's linkProductionIdentity() write shape, but requires explicit owner
 * attestation because automated code/legacy recovery is blocked for protected
 * and admin accounts.
 *
 * Safety:
 *   - Dry-run by default; writes only with --confirm --owner-verified-identity.
 *   - Requires SANITY_* and a Production Clerk secret key (sk_live_).
 *   - Refuses if either identity is already linked, the canonical profile is
 *     missing, the Production account has application data, or the canonical
 *     profile is an admin (unless --allow-admin is also passed).
 *   - Never merges, deletes, or overwrites user/application data.
 *   - Does not print emails, secrets, or user data. Prints IDs and counts only.
 *
 * Usage (owner only, after verifying control of both identities out of band):
 *   node --env-file=<production-secrets> scripts/migration/owner-assisted-recovery.mjs \
 *     --production-user-id user_... \
 *     --canonical-id user_... \
 *     --owner-verified-identity --confirm
 */
import crypto from "node:crypto";
import { createClient } from "@sanity/client";
import { createClerkClient } from "@clerk/backend";

function fail(code, message) {
  console.error(JSON.stringify({ ok: false, code, message }));
  process.exit(1);
}
function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")
    ? process.argv[i + 1].trim()
    : "";
}
function safeDocIdPart(value) {
  return String(value || "").replace(/[^a-zA-Z0-9_-]/g, "_");
}
const args = process.argv.slice(2);
const productionUserId = argValue("--production-user-id");
const canonicalId = argValue("--canonical-id");
const requestedCanonicalDocId = argValue("--canonical-doc-id");
const note = argValue("--note");
const confirm = args.includes("--confirm");
const ownerVerified = args.includes("--owner-verified-identity");
const allowAdmin = args.includes("--allow-admin");
const existingProductionLink = args.includes("--existing-production-link");
const allowProductionPlaceholderAdmin = args.includes("--allow-production-placeholder-admin");
if (!productionUserId || !canonicalId) {
  fail("missing_arguments", "Provide --production-user-id and --canonical-id");
}
if (productionUserId === canonicalId) {
  fail("same_identity", "Production user ID and canonical ID must be different");
}
if (confirm && !ownerVerified) {
  fail(
    "owner_attestation_required",
    "Owner must verify control of both identities out of band, then pass --owner-verified-identity with --confirm",
  );
}

const sanityProjectId =
  process.env.SANITY_PROJECT_ID || process.env.EXPO_PUBLIC_SANITY_PROJECT_ID || "";
const sanityDataset =
  process.env.SANITY_DATASET || process.env.EXPO_PUBLIC_SANITY_DATASET || "production";
const sanityToken =
  process.env.SANITY_API_TOKEN || process.env.SANITY_AUTH_TOKEN || process.env.EXPO_PUBLIC_SANITY_TOKEN || "";
const clerkSecret = process.env.CLERK_PROD_SECRET_KEY || process.env.CLERK_SECRET_KEY || "";
if (!sanityProjectId || !sanityToken) fail("missing_sanity_env", "SANITY_* environment is not configured");
if (!clerkSecret.startsWith("sk_live_")) {
  fail("missing_production_clerk_env", "CLERK_PROD_SECRET_KEY (sk_live_) is required");
}

const sanity = createClient({
  projectId: sanityProjectId,
  dataset: sanityDataset,
  apiVersion: "2023-05-03",
  token: sanityToken,
  useCdn: false,
});
const clerk = createClerkClient({ secretKey: clerkSecret });

const linkId = `authIdentity-production-${safeDocIdPart(productionUserId)}`;
const guardId = `identityGuard-${safeDocIdPart(canonicalId)}`;

try {
  const productionUser = await clerk.users.getUser(productionUserId).catch(() => null);
  if (!productionUser) fail("production_user_not_found", "Production Clerk user was not found");
  if (productionUser.publicMetadata?.canonicalUserId) {
    fail("production_user_already_has_canonical_metadata", "Production user already has canonicalUserId metadata");
  }

  const list = await clerk.users.getUserList({ externalId: [canonicalId], limit: 1 });
  const importedUsers = Array.isArray(list?.data) ? list.data : Array.isArray(list) ? list : [];
  const importedUser = importedUsers[0] || null;
  if (!importedUser && !existingProductionLink) {
    fail(
      "target_not_ready",
      "No imported Production user with externalId == canonicalId exists yet. When the Clerk import was not executed, pass --existing-production-link after owner verification.",
    );
  }
  if (importedUser && importedUser.id === productionUserId) {
    fail("same_identity", "Production user is already the imported user");
  }
  const importedClerkUserId = importedUser?.id || null;

  const [existingLink, existingGuard, canonicalDocs] = await Promise.all([
    sanity.fetch(`*[_id == $id][0]{_id}`, { id: linkId }),
    sanity.fetch(`*[_id == $id][0]{_id}`, { id: guardId }),
    sanity.fetch(
      `*[_type == "users" && (clerkId == $c || clerkProdId == $c)]{_id, clerkId, clerkProdId, isAdmin, points}`,
      { c: canonicalId },
    ),
  ]);
  if (existingLink) fail("production_user_already_linked", "An authIdentity link already exists for this Production user");
  if (existingGuard) fail("canonical_id_already_linked", "An identityGuard already exists for this canonical ID");
  if (!Array.isArray(canonicalDocs) || canonicalDocs.length === 0) {
    fail("canonical_profile_missing", "Canonical Sanity profile was not found");
  }
  let canonicalDoc = null;
  if (requestedCanonicalDocId) {
    canonicalDoc =
      canonicalDocs.find((doc) => doc?._id === requestedCanonicalDocId) || null;
    if (!canonicalDoc) {
      fail(
        "canonical_doc_not_matched",
        "--canonical-doc-id must be one of the Sanity documents that carry this canonical ID",
      );
    }
  } else if (canonicalDocs.length === 1) {
    canonicalDoc = canonicalDocs[0];
  } else {
    fail(
      "canonical_doc_ambiguous",
      "Multiple Sanity documents carry this canonical ID. Review them and pass --canonical-doc-id with the original document.",
    );
  }
  const canonicalIsAdmin = canonicalDoc?.isAdmin === true || canonicalDocs.some((doc) => doc?.isAdmin === true);
  if (canonicalIsAdmin && !allowAdmin) {
    fail("admin_manual_review", "Canonical profile is an admin; pass --allow-admin only after separate owner/admin approval");
  }

  const productionUserDocs = await sanity.fetch(
    `*[_type == "users" && (clerkId == $p || clerkProdId == $p)]{_id, points, transactions, referrals, referralBy, isAdmin, isDriver, streak, lastRewardDate}`,
    { p: productionUserId },
  );
  for (const doc of productionUserDocs || []) {
    const hasValueData =
      Number(doc?.points || 0) > 0 ||
      (Array.isArray(doc?.transactions) && doc.transactions.length > 0) ||
      (Array.isArray(doc?.referrals) && doc.referrals.length > 0) ||
      Boolean(doc?.referralBy) ||
      doc?.isDriver === true ||
      Number(doc?.streak || 0) > 0 ||
      Boolean(doc?.lastRewardDate);
    if (hasValueData) {
      fail(
        "production_account_has_data",
        "Production account has application data; do not merge. Resolve with manual owner review",
      );
    }
    if (doc?.isAdmin === true && !allowProductionPlaceholderAdmin) {
      fail(
        "production_placeholder_is_admin",
        "Production placeholder document has isAdmin=true; pass --allow-production-placeholder-admin only after owner review",
      );
    }
  }
  const linkedNonUserDocs = await sanity.fetch(
    `*[_type != "users" && (userId == $p || fromUserId == $p || toUserId == $p || senderId == $p || recipientId == $p || clerkId == $p || clerkProdId == $p)][0...1]{_id}`,
    { p: productionUserId },
  );
  if (Array.isArray(linkedNonUserDocs) && linkedNonUserDocs.length > 0) {
    fail("production_account_has_related_data", "Production account is referenced by other records; manual owner review required");
  }

  const summary = {
    ok: true,
    mode: confirm ? "confirm" : "dry-run",
    productionUserId,
    canonicalId,
    canonicalDocId: canonicalDoc?._id || null,
    importedClerkUserId,
    canonicalProfileCount: canonicalDocs.length,
    canonicalIsAdmin,
    productionProfileDocCount: Array.isArray(productionUserDocs) ? productionUserDocs.length : 0,
    linkId,
    guardId,
    writesPerformed: false,
  };
  if (!confirm) {
    console.log(JSON.stringify({ ...summary, message: "Dry run only. Re-run with --owner-verified-identity --confirm." }, null, 2));
    process.exit(0);
  }

  const nowIso = new Date().toISOString();
  const auditId = `recoveryAudit-${crypto.randomUUID()}`;
  const recoveryCodeId = `recoveryCode-${safeDocIdPart(canonicalId)}`;
  const [activeCode, pendingStates] = await Promise.all([
    sanity.fetch(`*[_id == $id && !defined(usedAt)][0]{_id}`, { id: recoveryCodeId }),
    sanity.fetch(`*[_type == "recoveryState" && productionClerkUserId == $p && !defined(usedAt)]{_id}`, {
      p: productionUserId,
    }),
  ]);

  let tx = sanity
    .transaction()
    .create({
      _id: linkId,
      _type: "authIdentity",
      instance: "production",
      clerkUserId: productionUserId,
      canonicalId,
      canonicalDocId: canonicalDoc._id,
      method: "owner_assisted_manual",
      linkedAt: nowIso,
      importedClerkUserId,
      ownerVerifiedIdentity: true,
      note: note || "",
    })
    .create({
      _id: guardId,
      _type: "identityGuard",
      canonicalId,
      canonicalDocId: canonicalDoc._id,
      productionClerkUserId: productionUserId,
      method: "owner_assisted_manual",
      linkedAt: nowIso,
    })
    .create({
      _id: auditId,
      _type: "recoveryAudit",
      event: "owner_assisted_identity_linked",
      method: "owner_assisted_manual",
      productionClerkUserId: productionUserId,
      canonicalId,
      canonicalDocId: canonicalDoc._id,
      importedClerkUserId,
      ownerVerifiedIdentity: true,
      linkedAt: nowIso,
      note: note || "",
    });
  if (activeCode?._id) {
    tx = tx.patch(activeCode._id, {
      set: { usedAt: nowIso, usedByProductionClerkUserId: productionUserId, linkedCanonicalId: canonicalId },
    });
  }
  for (const state of pendingStates || []) {
    if (state?._id) {
      tx = tx.patch(state._id, { set: { usedAt: nowIso, linkedCanonicalId: canonicalId } });
    }
  }
  await tx.commit();

  // Add the additive clerkProdId link to the explicit original document so
  // every server lookup resolves it. No data is merged.
  if (canonicalDoc?._id) {
    await sanity
      .patch(canonicalDoc._id)
      .set({ clerkProdId: productionUserId })
      .commit();
  }

  for (const doc of productionUserDocs || []) {
    await sanity
      .patch(doc._id)
      .set({ recoveryPlaceholder: true, linkedToCanonicalId: canonicalId, linkedAt: nowIso })
      .commit();
  }

  let metadataSynced = true;
  try {
    await clerk.users.updateUser(productionUserId, {
      publicMetadata: {
        ...(productionUser.publicMetadata || {}),
        canonicalUserId: canonicalId,
      },
    });
  } catch {
    metadataSynced = false;
  }

  console.log(
    JSON.stringify(
      {
        ...summary,
        writesPerformed: true,
        auditId,
        metadataSynced,
        consumedRecoveryCode: Boolean(activeCode?._id),
        closedPendingRecoveryStates: Array.isArray(pendingStates) ? pendingStates.length : 0,
        message: metadataSynced
          ? "Owner-assisted identity link created and canonical metadata synced."
          : "Link created, but canonical metadata sync failed; /api/recovery/status will retry the sync on next authenticated request.",
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(JSON.stringify({ ok: false, code: "owner_assisted_recovery_failed", message: error?.message || String(error) }));
  process.exit(1);
}

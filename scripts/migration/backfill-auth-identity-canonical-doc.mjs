#!/usr/bin/env node
/**
 * Backfill the explicit canonical Sanity document ID onto an existing
 * server-managed authIdentity link (and its identityGuard/recoveryAudit docs).
 *
 * Dry-run by default. Writes only with --confirm. Never modifies user
 * documents, never deletes documents, and never prints emails or secrets.
 *
 * Usage:
 *   node --env-file=<production-secrets> scripts/migration/backfill-auth-identity-canonical-doc.mjs \
 *     --production-user-id user_... \
 *     --canonical-doc-id SanityDocId \
 *     --confirm
 */
import { createClient } from "@sanity/client";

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
const canonicalDocId = argValue("--canonical-doc-id");
const confirm = args.includes("--confirm");
if (!productionUserId || !canonicalDocId) {
  fail("missing_arguments", "Provide --production-user-id and --canonical-doc-id");
}

const projectId =
  process.env.SANITY_PROJECT_ID || process.env.EXPO_PUBLIC_SANITY_PROJECT_ID || "";
const dataset =
  process.env.SANITY_DATASET || process.env.EXPO_PUBLIC_SANITY_DATASET || "production";
const token =
  process.env.SANITY_API_TOKEN || process.env.SANITY_AUTH_TOKEN || process.env.EXPO_PUBLIC_SANITY_TOKEN || "";
if (!projectId || !token) fail("missing_sanity_env", "SANITY_* environment is not configured");

const sanity = createClient({ projectId, dataset, apiVersion: "2023-05-03", token, useCdn: false });

try {
  const linkId = `authIdentity-production-${safeDocIdPart(productionUserId)}`;
  const link = await sanity.fetch(
    `*[_id == $id && _type == "authIdentity"][0]{_id, canonicalId, canonicalDocId, clerkUserId}`,
    { id: linkId },
  );
  if (!link) fail("link_missing", "The authIdentity link was not found");
  if (link.clerkUserId !== productionUserId) {
    fail("link_mismatch", "authIdentity clerkUserId does not match the requested Production user");
  }
  const canonicalId = typeof link.canonicalId === "string" ? link.canonicalId.trim() : "";
  if (!canonicalId) fail("canonical_id_missing", "authIdentity has no canonicalId");
  if (link.canonicalDocId && link.canonicalDocId !== canonicalDocId) {
    fail(
      "existing_canonical_doc_conflict",
      "authIdentity already has a different canonicalDocId; review before changing",
    );
  }

  const doc = await sanity.fetch(`*[_id == $id][0]`, { id: canonicalDocId });
  if (!doc) fail("canonical_doc_missing", "The requested canonical Sanity document was not found");
  if (doc._type !== "users") fail("canonical_doc_not_user", "Canonical document is not a user profile");
  if (doc.recoveryPlaceholder === true) {
    fail("canonical_doc_placeholder", "Canonical document is a placeholder and cannot be authoritative");
  }
  if (doc.clerkId !== canonicalId && doc.clerkProdId !== canonicalId) {
    fail("canonical_doc_mismatch", "Canonical document does not belong to the linked canonicalId");
  }

  const guardId = `identityGuard-${safeDocIdPart(canonicalId)}`;
  const guard = await sanity.fetch(`*[_id == $id][0]{_id, canonicalDocId}`, { id: guardId });
  const audits = await sanity.fetch(
    `*[_type == "recoveryAudit" && canonicalId == $c && productionClerkUserId == $p]{_id, canonicalDocId}`,
    { c: canonicalId, p: productionUserId },
  );

  const summary = {
    ok: true,
    mode: confirm ? "confirm" : "dry-run",
    productionUserId,
    canonicalId,
    canonicalDocId,
    linkId,
    linkAlreadyBackfilled: link.canonicalDocId === canonicalDocId,
    guardId: guard?._id || null,
    auditIds: (audits || []).map((audit) => audit._id),
    writesPerformed: false,
  };
  if (!confirm) {
    console.log(JSON.stringify({ ...summary, message: "Dry run only. Re-run with --confirm." }, null, 2));
    process.exit(0);
  }

  const patches = [];
  if (link.canonicalDocId !== canonicalDocId) {
    await sanity.patch(link._id).set({ canonicalDocId }).commit();
    patches.push(link._id);
  }
  if (guard?._id && guard.canonicalDocId !== canonicalDocId) {
    await sanity.patch(guard._id).set({ canonicalDocId }).commit();
    patches.push(guard._id);
  }
  for (const audit of audits || []) {
    if (audit.canonicalDocId === canonicalDocId) continue;
    await sanity.patch(audit._id).set({ canonicalDocId }).commit();
    patches.push(audit._id);
  }
  console.log(
    JSON.stringify(
      {
        ...summary,
        writesPerformed: patches.length > 0,
        patchedIds: patches,
        message: "Canonical document ID added to server identity metadata. No user document changed.",
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(
    JSON.stringify({
      ok: false,
      code: "backfill_canonical_doc_failed",
      message: error?.message || String(error),
    }),
  );
  process.exit(1);
}

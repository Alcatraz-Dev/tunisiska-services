#!/usr/bin/env node
/**
 * Read-only identity reconciliation audit.
 *
 * Usage: node --env-file=.env scripts/migration/audit-identity-reconciliation.mjs
 *
 * Prints aggregates and document IDs only. Never prints emails, names, phones,
 * tokens, or full user records.
 */
import fs from "node:fs";
import { createClient } from "@sanity/client";

const projectId = process.env.SANITY_PROJECT_ID || process.env.EXPO_PUBLIC_SANITY_PROJECT_ID || "";
const dataset = process.env.SANITY_DATASET || process.env.EXPO_PUBLIC_SANITY_DATASET || "production";
const token = process.env.SANITY_API_TOKEN || process.env.EXPO_PUBLIC_SANITY_TOKEN || "";
if (!projectId) {
  console.error("Missing Sanity project ID");
  process.exit(1);
}
const sanity = createClient({ projectId, dataset, apiVersion: "2023-05-03", token, useCdn: false });

const cutoff = process.argv.find((arg) => arg.startsWith("--since="))?.slice(8) || "2026-12-29T00:00:00.000Z";
const fields = `_id, clerkId, clerkProdId, email, isAdmin, points, createdAt, _createdAt, _updatedAt, transactions, referrals, referralBy, isDriver, streak, recoveryPlaceholder, linkedToCanonicalId`;
const users = await sanity.fetch(`*[_type == "users"]{${fields}}`);
const norm = (value) => String(value || "").trim().toLowerCase();
const isNew = (user) => String(user._createdAt || user.createdAt || "") >= cutoff;

const byEmail = new Map();
const byClerk = new Map();
for (const user of users) {
  const email = norm(user.email);
  if (email) {
    if (!byEmail.has(email)) byEmail.set(email, []);
    byEmail.get(email).push(user);
  }
  const clerkId = String(user.clerkId || "").trim();
  if (clerkId) {
    if (!byClerk.has(clerkId)) byClerk.set(clerkId, []);
    byClerk.get(clerkId).push(user);
  }
}

const orderTypes = [
  "taxiOrder",
  "shippingOrder",
  "containerShippingOrder",
  "moveOrder",
  "moveCleaningOrder",
];
const groups = [];
const seen = new Set();
const addGroup = (reason, docs) => {
  if (!docs || docs.length < 2) return;
  const key = docs
    .map((doc) => doc._id)
    .sort()
    .join("|");
  if (seen.has(key)) return;
  seen.add(key);
  groups.push({ reason, docs });
};
for (const docs of byEmail.values()) addGroup("email", docs);
for (const docs of byClerk.values()) addGroup("clerkId", docs);

const dupIds = [...new Set(groups.flatMap((group) => group.docs.map((doc) => doc._id)))];
const refCounts = {};
for (const id of dupIds) {
  const counts = {};
  for (const type of orderTypes) {
    counts[type] = await sanity.fetch(`count(*[_type == $type && userId == $id])`, { type, id });
  }
  counts.friendFrom = await sanity.fetch(`count(*[_type == "friendRequest" && fromUserId == $id])`, { id });
  counts.friendTo = await sanity.fetch(`count(*[_type == "friendRequest" && toUserId == $id])`, { id });
  counts.notifications = await sanity.fetch(`count(*[_type == "notificationHistory" && userId == $id])`, { id });
  refCounts[id] = counts;
}

const safe = (user) => ({
  id: user._id,
  isNew: isNew(user),
  isAdmin: user.isAdmin === true,
  points: Number(user.points || 0),
  transactions: Array.isArray(user.transactions) ? user.transactions.length : 0,
  referrals: Array.isArray(user.referrals) ? user.referrals.length : 0,
  hasReferralBy: Boolean(user.referralBy),
  isDriver: user.isDriver === true,
  placeholder: user.recoveryPlaceholder === true,
  linkedTo: user.linkedToCanonicalId || null,
  clerkIdIsProduction: String(user.clerkId || "").startsWith("user_3O"),
  hasProdId: Boolean(user.clerkProdId),
  refs: refCounts[user._id] || {},
});

console.log(
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      dataset,
      cutoff,
      totals: {
        users: users.length,
        clerkProdIdMapped: users.filter((user) => user.clerkProdId).length,
        placeholders: users.filter((user) => user.recoveryPlaceholder === true).length,
        admins: users.filter((user) => user.isAdmin === true).length,
        withPoints: users.filter((user) => Number(user.points || 0) > 0).length,
        newSinceCutoff: users.filter(isNew).length,
      },
      duplicateEmailGroups: [...byEmail.values()].filter((docs) => docs.length > 1).length,
      duplicateEmailExtraDocs: [...byEmail.values()]
        .filter((docs) => docs.length > 1)
        .reduce((sum, docs) => sum + docs.length - 1, 0),
      duplicateClerkIdGroups: [...byClerk.values()].filter((docs) => docs.length > 1).length,
      duplicateClerkIdExtraDocs: [...byClerk.values()]
        .filter((docs) => docs.length > 1)
        .reduce((sum, docs) => sum + docs.length - 1, 0),
      duplicateGroups: groups.map((group) => ({
        reason: group.reason,
        docs: group.docs.map(safe),
      })),
      newDocs: users.filter(isNew).map(safe),
      newReferences: Object.fromEntries(
        await Promise.all([
          ...orderTypes.map(async (type) => [
            type,
            await sanity.fetch(`count(*[_type == $type && _createdAt >= $cutoff])`, { type, cutoff }),
          ]),
          [
            "friendRequest",
            await sanity.fetch(`count(*[_type == "friendRequest" && _createdAt >= $cutoff])`, { cutoff }),
          ],
          [
            "notificationHistory",
            await sanity.fetch(`count(*[_type == "notificationHistory" && _createdAt >= $cutoff])`, { cutoff }),
          ],
        ]),
      ),
    },
    null,
    2,
  ),
);

// Optional comparison with the local Development Clerk export.
const devExportPath =
  process.env.CLERK_DEV_EXPORT ||
  `${process.env.HOME}/.tunisiska-secure-backups/clerk-users/clerk-development-api-export-2026-12-28.json`;
if (fs.existsSync(devExportPath)) {
  const devUsers = JSON.parse(fs.readFileSync(devExportPath, "utf8"));
  const devById = new Map(devUsers.map((user) => [user.id, user]));
  const primaryEmail = (user) =>
    user.email_addresses?.find((item) => item.id === user.primary_email_address_id) ||
    user.email_addresses?.[0] ||
    {};
  const relayUsers = devUsers.filter((user) => /@privaterelay\.appleid\.com$/i.test(primaryEmail(user).email_address || ""));
  const unverified = devUsers.filter((user) => primaryEmail(user).verification?.status !== "verified");
  const sanityMappedToDev = users.filter((user) => devById.has(String(user.clerkId))).length;
  const unknownLegacy = users.filter(
    (user) => !user.clerkProdId && !devById.has(String(user.clerkId)) && !String(user.clerkId || "").startsWith("user_3O"),
  );
  console.log(
    JSON.stringify(
      {
        clerkDevComparison: {
          devUsers: devUsers.length,
          sanityUsersMappedToDevClerk: sanityMappedToDev,
          devRelayUsers: relayUsers.length,
          devRelayVerified: relayUsers.filter((user) => primaryEmail(user).verification?.status === "verified").length,
          devUnverifiedPrimaryEmail: unverified.length,
          unknownLegacyClerkIds: unknownLegacy.length,
          unknownLegacySample: unknownLegacy.slice(0, 5).map((user) => ({
            id: user._id,
            isAdmin: user.isAdmin === true,
          })),
        },
      },
      null,
      2,
    ),
  );
}

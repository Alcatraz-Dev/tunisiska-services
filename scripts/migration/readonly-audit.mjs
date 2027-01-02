#!/usr/bin/env node
/**
 * READ-ONLY migration pre-flight audit.
 *
 * Reads Sanity (public dataset) and Clerk (Backend API) and prints ONLY
 * aggregate counts. It never prints tokens, emails, names, or user IDs, and it
 * never writes, deletes, or merges anything.
 *
 * Usage: node --env-file=.env scripts/migration/readonly-audit.mjs
 */
const projectId =
  process.env.SANITY_PROJECT_ID || process.env.EXPO_PUBLIC_SANITY_PROJECT_ID || "";
const dataset =
  process.env.SANITY_DATASET || process.env.EXPO_PUBLIC_SANITY_DATASET || "production";
const clerkSecret =
  process.env.CLERK_SECRET_KEY || process.env.EXPO_PUBLIC_CLERK_SECRET_KEY || "";

if (!projectId) {
  console.error("Missing Sanity project id.");
  process.exit(1);
}

async function sanityQuery(query) {
  const url = `https://${projectId}.api.sanity.io/v2026-12-01/data/query/${encodeURIComponent(dataset)}?query=${encodeURIComponent(query)}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Sanity query failed (${response.status})`);
  }
  const json = await response.json();
  return json.result;
}

async function fetchAllClerkUsers(secret) {
  if (!secret) return { ok: false, reason: "no secret key in env", users: [] };
  const users = [];
  let offset = 0;
  const limit = 100;
  for (let page = 0; page < 20; page += 1) {
    const response = await fetch(
      `https://api.clerk.com/v1/users?limit=${limit}&offset=${offset}`,
      { headers: { Authorization: `Bearer ${secret}` } },
    );
    if (!response.ok) {
      return { ok: false, reason: `HTTP ${response.status}`, users: [] };
    }
    const batch = await response.json();
    if (!Array.isArray(batch)) break;
    users.push(...batch);
    if (batch.length < limit) break;
    offset += limit;
  }
  return { ok: true, users };
}

function duplicatesBy(items, keyFn) {
  const groups = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!key) continue;
    groups.set(key, (groups.get(key) || 0) + 1);
  }
  return [...groups.values()].filter((count) => count > 1).length;
}

const docTypes = [
  "users",
  "shippingOrder",
  "containerShippingOrder",
  "taxiOrder",
  "moveOrder",
  "moveCleaningOrder",
  "friendRequest",
  "announcement",
  "notificationHistory",
];

const counts = {};
for (const type of docTypes) {
  counts[type] = await sanityQuery(`count(*[_type == "${type}"])`);
}

const sanityUsers = await sanityQuery(
  '*[_type == "users"]{_id, clerkId, clerkProdId, email, isAdmin, expoPushToken, pushToken, points, transactions, referrals}',
);

const clerkResult = await fetchAllClerkUsers(clerkSecret);

const report = {
  sanity: {
    documentCounts: counts,
    users: {
      total: sanityUsers.length,
      withClerkId: sanityUsers.filter((u) => u.clerkId).length,
      missingClerkId: sanityUsers.filter((u) => !u.clerkId).length,
      withClerkProdId: sanityUsers.filter((u) => u.clerkProdId).length,
      missingEmail: sanityUsers.filter((u) => !u.email).length,
      duplicateClerkIdGroups: duplicatesBy(sanityUsers, (u) => u.clerkId),
      duplicateEmailGroups: duplicatesBy(
        sanityUsers,
        (u) => (u.email || "").toLowerCase().trim(),
      ),
      admins: sanityUsers.filter((u) => u.isAdmin === true).length,
      withPushToken: sanityUsers.filter((u) => u.expoPushToken || u.pushToken).length,
      withPointsField: sanityUsers.filter((u) => typeof u.points === "number").length,
      withTransactions: sanityUsers.filter(
        (u) => Array.isArray(u.transactions) && u.transactions.length > 0,
      ).length,
      withReferrals: sanityUsers.filter(
        (u) => Array.isArray(u.referrals) && u.referrals.length > 0,
      ).length,
    },
  },
  clerk: clerkResult.ok
    ? {
        total: clerkResult.users.length,
        passwordEnabled: clerkResult.users.filter((u) => u.password_enabled ?? u.passwordEnabled).length,
        withExternalId: clerkResult.users.filter((u) => u.external_id ?? u.externalId).length,
        oauthGoogle: clerkResult.users.filter((u) =>
          (u.external_accounts || u.externalAccounts || []).some(
            (acc) => acc.provider === "oauth_google" || acc.provider === "google",
          ),
        ).length,
        oauthApple: clerkResult.users.filter((u) =>
          (u.external_accounts || u.externalAccounts || []).some(
            (acc) => acc.provider === "oauth_apple" || acc.provider === "apple",
          ),
        ).length,
      }
    : { error: clerkResult.reason },
};

if (clerkResult.ok) {
  const clerkIds = new Set();
  for (const user of clerkResult.users) {
    if (user.id) clerkIds.add(user.id);
    const ext = user.external_id ?? user.externalId;
    if (ext) clerkIds.add(ext);
  }
  const sanityIds = new Set();
  for (const doc of sanityUsers) {
    if (doc.clerkId) sanityIds.add(doc.clerkId);
    if (doc.clerkProdId) sanityIds.add(doc.clerkProdId);
  }
  report.crossCheck = {
    sanityUserDocsWithoutMatchingClerkUser: sanityUsers.filter(
      (u) =>
        (!u.clerkId || !clerkIds.has(u.clerkId)) &&
        (!u.clerkProdId || !clerkIds.has(u.clerkProdId)),
    ).length,
    clerkUsersWithoutMatchingSanityUserDoc: clerkResult.users.filter((u) => {
      const ext = u.external_id ?? u.externalId;
      return !sanityIds.has(u.id) && !(ext && sanityIds.has(ext));
    }).length,
  };
}

console.log(JSON.stringify(report, null, 2));

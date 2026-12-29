#!/usr/bin/env node
/**
 * READ-ONLY migration dataset builder.
 *
 * Combines:
 *   1. Official Clerk Dashboard CSV export (passwords, names, verified emails)
 *   2. Clerk Backend API user export (metadata, external accounts, state)
 *   3. Full Sanity dataset export (NDJSON) and all user-linked documents
 *
 * Writes ONLY to the private backup directory outside the repository, with
 * directory mode 700 and file mode 600. Prints aggregate counts and checksums
 * only — never emails, names, user IDs, password material, or secrets.
 *
 * Usage:
 *   node --env-file=.env scripts/migration/prepare-dataset.mjs
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BACKUP_ROOT = path.join(os.homedir(), ".tunisiska-secure-backups");
const CSV_PATH = path.join(
  BACKUP_ROOT,
  "clerk-users",
  "clerk-development-users-2026-12-28.csv",
);
const DATE = new Date().toISOString().slice(0, 10);

const env = process.env;
const projectId =
  env.SANITY_PROJECT_ID || env.EXPO_PUBLIC_SANITY_PROJECT_ID || "";
const dataset =
  env.SANITY_DATASET || env.EXPO_PUBLIC_SANITY_DATASET || "production";
const sanityToken =
  env.SANITY_API_TOKEN || env.SANITY_AUTH_TOKEN || env.EXPO_PUBLIC_SANITY_TOKEN || "";
const clerkSecret = env.CLERK_SECRET_KEY || env.EXPO_PUBLIC_CLERK_SECRET_KEY || "";

if (!projectId || !sanityToken || !clerkSecret) {
  console.error("Missing env inputs (Sanity project/token or Clerk secret).");
  process.exit(1);
}
if (!fs.existsSync(CSV_PATH)) {
  console.error("Clerk Dashboard CSV is missing from the secure backup directory.");
  process.exit(1);
}

function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}
function writePrivate(file, content) {
  ensurePrivateDir(path.dirname(file));
  fs.writeFileSync(file, content, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}
function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  const header = rows.shift() || [];
  return rows
    .filter((r) => r.some((v) => v.trim() !== ""))
    .map((r) => Object.fromEntries(header.map((h, idx) => [h, r[idx] ?? ""])));
}

async function fetchAllClerkUsers() {
  const users = [];
  let offset = 0;
  for (let page = 0; page < 20; page += 1) {
    const response = await fetch(
      `https://api.clerk.com/v1/users?limit=100&offset=${offset}`,
      { headers: { Authorization: `Bearer ${clerkSecret}` } },
    );
    if (!response.ok) throw new Error(`Clerk API failed (${response.status})`);
    const batch = await response.json();
    if (!Array.isArray(batch)) break;
    users.push(...batch);
    if (batch.length < 100) break;
    offset += 100;
  }
  return users;
}

async function fetchSanityExport() {
  const url = `https://${projectId}.api.sanity.io/v2021-06-07/data/export/${encodeURIComponent(dataset)}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${sanityToken}` },
  });
  if (!response.ok) {
    throw new Error(`Sanity export failed (${response.status})`);
  }
  return response.text();
}

function collectStringMatches(value, idSet, emailSet, currentPath, matches, depth = 0) {
  if (depth > 14 || value == null) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (idSet.has(trimmed)) {
      matches.push({ path: currentPath, match: "id" });
    } else if (emailSet.has(trimmed.toLowerCase())) {
      matches.push({ path: currentPath, match: "email" });
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, idx) => {
      collectStringMatches(entry, idSet, emailSet, `${currentPath}[${idx}]`, matches, depth + 1);
    });
    return;
  }
  if (typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      collectStringMatches(entry, idSet, emailSet, currentPath ? `${currentPath}.${key}` : key, matches, depth + 1);
    }
  }
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim() !== "";
}

const csvRows = parseCsv(fs.readFileSync(CSV_PATH, "utf8").replace(/^\uFEFF/, ""));
const clerkUsers = await fetchAllClerkUsers();
const sanityText = await fetchSanityExport();
const sanityLines = sanityText.split("\n").filter((line) => line.trim() !== "");
const sanityDocs = [];
for (const line of sanityLines) {
  try {
    sanityDocs.push(JSON.parse(line));
  } catch {
    // Skip malformed line but keep the raw export intact.
  }
}

const clerkById = new Map(clerkUsers.map((u) => [u.id, u]));
const sanityDocTypes = {};
for (const doc of sanityDocs) {
  const type = doc._type || "<system/asset>";
  sanityDocTypes[type] = (sanityDocTypes[type] || 0) + 1;
}

// Sanity user documents indexed by their Clerk links.
const sanityUserDocs = sanityDocs.filter((d) => d._type === "users");
const sanityUsersByClerkId = new Map();
for (const doc of sanityUserDocs) {
  for (const key of [doc.clerkId, doc.clerkProdId].filter(Boolean)) {
    if (!sanityUsersByClerkId.has(key)) sanityUsersByClerkId.set(key, []);
    sanityUsersByClerkId.get(key).push(doc);
  }
}
const sanityIds = new Set();
const sanityEmails = new Set();
for (const doc of sanityUserDocs) {
  if (doc.clerkId) sanityIds.add(doc.clerkId);
  if (doc.clerkProdId) sanityIds.add(doc.clerkProdId);
  if (nonEmpty(doc.email)) sanityEmails.add(doc.email.toLowerCase().trim());
}

const mergedUsers = [];
const stats = {
  csvRows: csvRows.length,
  clerkApiUsers: clerkUsers.length,
  idsMatched: 0,
  csvPasswordDigests: 0,
  csvPasswordsWithHasher: 0,
  apiPasswordEnabled: 0,
  googleAccounts: 0,
  appleAccounts: 0,
  passwordOnly: 0,
  googleEmailMatch: 0,
  appleEmailMatch: 0,
  applePrivateRelay: 0,
  applePrivateRelayEmailMatch: 0,
  sanitiesMatchedByClerkId: 0,
  usersWithMultipleSanityDocs: 0,
  usersWithoutSanityDoc: 0,
  linkedSanityDocs: 0,
  unlinkedClerkIds: [],
  matchedEmails: 0,
  matchedExternalAccounts: 0,
};

for (const row of csvRows) {
  const api = clerkById.get(row.id);
  if (api) stats.idsMatched += 1;
  if (nonEmpty(row.password_digest)) stats.csvPasswordDigests += 1;
  if (nonEmpty(row.password_digest) && nonEmpty(row.password_hasher)) {
    stats.csvPasswordsWithHasher += 1;
  }
  if (api?.password_enabled) stats.apiPasswordEnabled += 1;

  const primaryEmail =
    (api?.email_addresses || []).find(
      (e) => e.id === api?.primary_email_address_id,
    )?.email_address ||
    (api?.email_addresses || [])[0]?.email_address ||
    row.primary_email_address ||
    "";

  const externalAccounts = api?.external_accounts || [];
  const googleAccounts = externalAccounts.filter((a) => /google/i.test(a.provider));
  const appleAccounts = externalAccounts.filter((a) => /apple/i.test(a.provider));
  if (googleAccounts.length) {
    stats.googleAccounts += 1;
    if (
      googleAccounts.some(
        (a) =>
          nonEmpty(a.email_address) &&
          a.email_address.toLowerCase() === primaryEmail.toLowerCase(),
      )
    ) {
      stats.googleEmailMatch += 1;
    }
  }
  if (appleAccounts.length) {
    stats.appleAccounts += 1;
    const isRelay = /@privaterelay\.appleid\.com$/i.test(primaryEmail);
    const matches = appleAccounts.some(
      (a) =>
        nonEmpty(a.email_address) &&
        a.email_address.toLowerCase() === primaryEmail.toLowerCase(),
    );
    if (matches) stats.appleEmailMatch += 1;
    if (isRelay) {
      stats.applePrivateRelay += 1;
      if (matches) stats.applePrivateRelayEmailMatch += 1;
    }
  }
  if (!googleAccounts.length && !appleAccounts.length) stats.passwordOnly += 1;

  const idSet = new Set([
    row.id,
    api?.id,
    api?.external_id,
    ...(sanityUsersByClerkId.get(row.id) || []).flatMap((d) => [
      d.clerkId,
      d.clerkProdId,
    ]),
  ].filter(Boolean));
  const emailSet = new Set(
    [
      row.primary_email_address,
      primaryEmail,
      ...(row.verified_email_addresses || "").split(/[;,\s]+/),
      ...(api?.email_addresses || []).map((e) => e.email_address),
      ...externalAccounts.map((a) => a.email_address),
    ]
      .filter(nonEmpty)
      .map((e) => e.trim().toLowerCase()),
  );

  const exactUserDocs = [];
  const seenIds = new Set();
  for (const id of idSet) {
    for (const doc of sanityUsersByClerkId.get(id) || []) {
      if (!seenIds.has(doc._id)) {
        seenIds.add(doc._id);
        exactUserDocs.push(doc);
      }
    }
  }
  if (exactUserDocs.length > 0) stats.sanitiesMatchedByClerkId += 1;
  else stats.usersWithoutSanityDoc += 1;
  if (exactUserDocs.length > 1) stats.usersWithMultipleSanityDocs += 1;

  const linkedDocs = [];
  for (const doc of sanityDocs) {
    if (!doc._type || doc._type.startsWith("system.")) continue;
    if (doc._type === "users") continue;
    const matches = [];
    collectStringMatches(doc, idSet, emailSet, "", matches);
    if (matches.length > 0) {
      linkedDocs.push({
        _id: doc._id,
        _type: doc._type,
        matchedPaths: matches,
      });
      stats.linkedSanityDocs += 1;
    }
  }

  // Detect provider users by verified-email match (relinking strategy validation).
  const externalMatches = externalAccounts.map((a) => ({
    provider: a.provider,
    provider_user_id: a.provider_user_id || null,
    email_verified:
      a.verification?.status === "verified" ||
      a.verified_at != null ||
      Boolean(a.email_verified),
    email_matches_primary:
      nonEmpty(a.email_address) &&
      a.email_address.toLowerCase() === primaryEmail.toLowerCase(),
  }));
  if (externalMatches.some((m) => m.email_matches_primary)) stats.matchedEmails += 1;
  if (externalMatches.length > 0) stats.matchedExternalAccounts += 1;

  for (const doc of exactUserDocs) {
    if (doc._id) seenIds.add(doc._id);
  }

  const csvSensitive = { ...row };
  mergedUsers.push({
    clerkId: row.id,
    productionExternalIdExpected: row.id,
    csv: csvSensitive,
    api: api || null,
    primaryEmailVerified: (api?.email_addresses || []).some(
      (e) =>
        e.id === api?.primary_email_address_id && e.verification?.status === "verified",
    ),
    externalAccountLinks: externalMatches,
    sanityUserDocs: exactUserDocs,
    linkedSanityDocs: linkedDocs,
  });
}

const orphanSanityUserDocs = sanityUserDocs.filter((doc) => {
  const linked = [doc.clerkId, doc.clerkProdId].filter(Boolean);
  return !linked.some((id) => {
    const u = clerkById.get(id);
    return Boolean(u);
  });
});

// Duplicate summary (existing data quality findings, not modified).
const clerkIdGroups = new Map();
for (const doc of sanityUserDocs) {
  if (doc.clerkId) clerkIdGroups.set(doc.clerkId, (clerkIdGroups.get(doc.clerkId) || 0) + 1);
}
const emailGroups = new Map();
for (const doc of sanityUserDocs) {
  const e = (doc.email || "").toLowerCase().trim();
  if (e) emailGroups.set(e, (emailGroups.get(e) || 0) + 1);
}

const manifest = {
  generatedAt: new Date().toISOString(),
  sources: {
    clerkDevelopmentInstance: "ins_32Ocetmc0MPYJ1OvzvjLwVkZGUk",
    clerkProductionInstance: "ins_3O7CyUIhJzqulOYUHJ10JBQznxf",
    sanityProjectId: projectId,
    sanityDataset: dataset,
  },
  files: {},
  counts: {
    csvRows: stats.csvRows,
    clerkApiUsers: stats.clerkApiUsers,
    idsMatched: stats.idsMatched,
    csvPasswordDigests: stats.csvPasswordDigests,
    csvPasswordsWithHasher: stats.csvPasswordsWithHasher,
    apiPasswordEnabled: stats.apiPasswordEnabled,
    googleAccounts: stats.googleAccounts,
    appleAccounts: stats.appleAccounts,
    passwordOnly: stats.passwordOnly,
    googleEmailMatch: stats.googleEmailMatch,
    appleEmailMatch: stats.appleEmailMatch,
    applePrivateRelay: stats.applePrivateRelay,
    applePrivateRelayEmailMatch: stats.applePrivateRelayEmailMatch,
    sanityTotalLines: sanityLines.length,
    sanityParsedDocs: sanityDocs.length,
    sanityDocTypes,
    sanityUsers: sanityUserDocs.length,
    sanityAdmins: sanityUserDocs.filter((d) => d.isAdmin === true).length,
    sanityWithPushToken: sanityUserDocs.filter((d) => d.expoPushToken || d.pushToken).length,
    sanityWithPoints: sanityUserDocs.filter((d) => typeof d.points === "number").length,
    sanityWithTransactions: sanityUserDocs.filter(
      (d) => Array.isArray(d.transactions) && d.transactions.length > 0,
    ).length,
    sanityWithReferrals: sanityUserDocs.filter(
      (d) => Array.isArray(d.referrals) && d.referrals.length > 0,
    ).length,
    orphanSanityUserDocs: orphanSanityUserDocs.length,
    duplicateClerkIdGroups: [...clerkIdGroups.values()].filter((n) => n > 1).length,
    duplicateEmailGroups: [...emailGroups.values()].filter((n) => n > 1).length,
    usersWithoutSanityDoc: stats.usersWithoutSanityDoc,
    usersWithMultipleSanityDocs: stats.usersWithMultipleSanityDocs,
    linkedSanityDocs: stats.linkedSanityDocs,
    matchedExternalAccounts: stats.matchedExternalAccounts,
    matchedEmails: stats.matchedEmails,
  },
  preservation: {
    passwords: "csv.password_digest + password_hasher preserved verbatim",
    metadata: "api.unsafe_metadata / public_metadata / private_metadata preserved verbatim",
    externalAccounts: "api.external_accounts preserved verbatim for relinking validation",
    adminPermissions: "sanityUserDocs[].isAdmin preserved verbatim",
    pointsReferralsFriendshipsOrders:
      "sanityUserDocs + linkedSanityDocs + full Sanity NDJSON export preserved",
  },
};

const out = {
  apiExport: path.join(BACKUP_ROOT, "clerk-users", `clerk-development-api-export-${DATE}.json`),
  sanityExport: path.join(BACKUP_ROOT, "sanity", `sanity-production-export-${DATE}.ndjson`),
  mergedDataset: path.join(BACKUP_ROOT, "dataset", `clerk-sanity-migration-dataset-${DATE}.json`),
  manifest: path.join(BACKUP_ROOT, "dataset", `migration-dataset-manifest-${DATE}.json`),
};

writePrivate(out.apiExport, JSON.stringify(clerkUsers, null, 2));
writePrivate(out.sanityExport, sanityText);
writePrivate(
  out.mergedDataset,
  JSON.stringify(
    {
      meta: {
        generatedAt: manifest.generatedAt,
        sources: manifest.sources,
        counts: manifest.counts,
        sanityExportFile: out.sanityExport,
        clerkApiExportFile: out.apiExport,
      },
      users: mergedUsers,
    },
    null,
    2,
  ),
);
manifest.files = {
  [path.basename(out.apiExport)]: { bytes: fs.statSync(out.apiExport).size, sha256: sha256(fs.readFileSync(out.apiExport, "utf8")) },
  [path.basename(out.sanityExport)]: { bytes: fs.statSync(out.sanityExport).size, sha256: sha256(sanityText) },
  [path.basename(out.mergedDataset)]: { bytes: fs.statSync(out.mergedDataset).size, sha256: sha256(fs.readFileSync(out.mergedDataset, "utf8")) },
};
writePrivate(out.manifest, JSON.stringify(manifest, null, 2));

for (const file of [out.apiExport, out.sanityExport, out.mergedDataset, out.manifest]) {
  const mode = (fs.statSync(file).mode & 0o777).toString(8);
  console.log(`Wrote ${file} (mode ${mode}, ${fs.statSync(file).size} bytes)`);
}
console.log("\nSummary:");
console.log(JSON.stringify(manifest.counts, null, 2));
console.log("\nChecksums:");
for (const [name, info] of Object.entries(manifest.files)) {
  console.log(`  ${name}: ${info.sha256} (${info.bytes} bytes)`);
}

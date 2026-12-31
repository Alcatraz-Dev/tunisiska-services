import express from "express";
import Stripe from "stripe";
import cors from "cors";
import dotenv from "dotenv";
import os from "os";
import crypto from "node:crypto";
import { createClient } from "@sanity/client";
import { createClerkClient, verifyToken } from "@clerk/backend";
import { startBridge, bridgeInfo, bridgeStatus, requestPairingCode, sendBridgeText, logoutBridge } from "./whatsapp-bridge.mjs";
import {
  authorizeSanityQueryRead,
  authorizeSanityDocumentRead,
  validateSanityReadResult,
  SANITY_PUBLIC_READ_TYPES,
} from "./sanityReadPolicy.mjs";
import {
  canUseSelfServiceRecovery,
  ensureSanityUserDoc,
  getSanityUserDocs,
  getVerifiedPrimaryEmail,
  isAdminFromUserDocs,
  resolveCanonicalForClerkUser as resolveCanonicalIdentity,
} from "./identityResolution.mjs";

dotenv.config();

const app = express();
// Native apps send no Origin header. Browsers are restricted when an allowlist
// is configured; until then the migration-safe default keeps existing web
// clients working. Set CORS_ALLOWED_ORIGINS in production.
const CORS_ALLOWED_ORIGINS = (process.env.CORS_ALLOWED_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || CORS_ALLOWED_ORIGINS.length === 0) return callback(null, true);
      return callback(null, CORS_ALLOWED_ORIGINS.includes(origin));
    },
    credentials: false,
  }),
);
const PORT = process.env.PORT || 3000;
// The WhatsApp gateway gets its own port: a dev server, another project or a
// Next app holding 3000 must not be able to take the session down with it.
const GATEWAY_PORT = Number(process.env.WHATSAPP_GATEWAY_PORT || 4100);

const CLERK_DEV_DEFAULT_ISSUER = "https://exact-doe-6.clerk.accounts.dev";
const CLERK_PROD_DEFAULT_ISSUER = "https://clerk.tunisiskamegaservices.pp.ua";

function normalizeIssuer(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function getStripeSecretKey() {
  // Server-only secret. Never accept an EXPO_PUBLIC_* variable: Expo inlines
  // those into the mobile/web bundle.
  return process.env.STRIPE_SECRET_KEY || "";
}

const ONLINE_PAYMENTS_ENABLED = process.env.ONLINE_PAYMENTS_ENABLED === "true";
const ONLINE_PAYMENTS_UNAVAILABLE_ERROR = "Online payments are temporarily unavailable.";
function sendOnlinePaymentsUnavailable(res) {
  return res.status(503).json({
    error: ONLINE_PAYMENTS_UNAVAILABLE_ERROR,
    code: "ONLINE_PAYMENTS_DISABLED",
  });
}

function getSanityEnv() {
  return {
    projectId: process.env.SANITY_PROJECT_ID || process.env.EXPO_PUBLIC_SANITY_PROJECT_ID || "",
    dataset: process.env.SANITY_DATASET || process.env.EXPO_PUBLIC_SANITY_DATASET || "production",
    // Server-only secret. Never accept an EXPO_PUBLIC_* variable: Expo inlines
    // those into the mobile/web bundle. The old client token is revoked.
    token:
      process.env.SANITY_API_TOKEN ||
      process.env.SANITY_AUTH_TOKEN ||
      "",
  };
}

function firstClerkSecretKey(candidates, expectedPrefix) {
  return candidates.find(
    (value) => typeof value === "string" && value.trim().startsWith(expectedPrefix),
  )?.trim() || "";
}

function parseAuthorizedParties(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function getClerkDevPublishableKey() {
  // Never let a production publishable key in EXPO_PUBLIC_* reach the
  // Development recovery page. Accept only a Development key.
  const candidates = [
    process.env.CLERK_DEV_PUBLISHABLE_KEY,
    process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY,
  ];
  return candidates.find(
    (value) => typeof value === "string" && value.trim().startsWith("pk_test_"),
  )?.trim() || "";
}

function buildAuthInstanceConfigs() {
  const devSecretKey = firstClerkSecretKey(
    [process.env.CLERK_DEV_SECRET_KEY],
    "sk_test_",
  );
  const prodSecretKey = firstClerkSecretKey(
    [process.env.CLERK_PROD_SECRET_KEY, process.env.CLERK_SECRET_KEY],
    "sk_live_",
  );
  const legacyAuthorizedParties = process.env.CLERK_AUTHORIZED_PARTIES;

  const definitions = [
    {
      id: "development",
      label: "Clerk Development",
      issuer: normalizeIssuer(process.env.CLERK_DEV_ISSUER || CLERK_DEV_DEFAULT_ISSUER),
      secretKey: devSecretKey,
      jwtKey: process.env.CLERK_DEV_JWT_KEY || "",
      authorizedParties: parseAuthorizedParties(
        process.env.CLERK_DEV_AUTHORIZED_PARTIES ?? legacyAuthorizedParties,
      ),
      publishableKey: getClerkDevPublishableKey(),
    },
    {
      id: "production",
      label: "Clerk Production",
      issuer: normalizeIssuer(process.env.CLERK_PROD_ISSUER || CLERK_PROD_DEFAULT_ISSUER),
      secretKey: prodSecretKey,
      jwtKey: process.env.CLERK_PROD_JWT_KEY || "",
      authorizedParties: parseAuthorizedParties(
        process.env.CLERK_PROD_AUTHORIZED_PARTIES ?? legacyAuthorizedParties,
      ),
      publishableKey: process.env.CLERK_PROD_PUBLISHABLE_KEY || "",
    },
  ];

  const configs = new Map();
  for (const definition of definitions) {
    const client =
      definition.secretKey ? createClerkClient({ secretKey: definition.secretKey }) : null;
    configs.set(definition.id, {
      ...definition,
      configured: Boolean(definition.secretKey || definition.jwtKey),
      client,
    });
  }
  return configs;
}

const authInstanceConfigs = buildAuthInstanceConfigs();

function getAuthInstanceConfig(instanceId) {
  return authInstanceConfigs.get(instanceId) || null;
}

function getConfiguredAuthInstances() {
  return [...authInstanceConfigs.values()].filter((instance) => instance.configured);
}

// Explicit-instance calls are the norm. This fallback exists only for legacy
// code paths during the transition and never mixes two configured instances
// inside one verification step.
function getClerkClient(instanceId) {
  if (instanceId) return getAuthInstanceConfig(instanceId)?.client || null;
  const production = getAuthInstanceConfig("production");
  if (production?.client) return production.client;
  return getAuthInstanceConfig("development")?.client || null;
}

const clerkUserCache = new Map();
const CLERK_USER_CACHE_TTL_MS = 60_000;

function clerkCacheKey(instanceId, userId) {
  return `${instanceId}:${userId}`;
}

async function getUserWithRetry(clerkClient, userId) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await clerkClient.users.getUser(userId);
    } catch (error) {
      lastError = error;
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

async function getCachedClerkUser(clerkClient, userId, instanceId) {
  const key = clerkCacheKey(instanceId, userId);
  const cached = clerkUserCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.user;
  }
  const user = await getUserWithRetry(clerkClient, userId);
  clerkUserCache.set(key, { user, expiresAt: Date.now() + CLERK_USER_CACHE_TTL_MS });
  return user;
}

async function resolveClerkUserByAnyId(clerkClient, anyId, instanceId) {
  if (!anyId || !clerkClient) return null;
  try {
    return await getCachedClerkUser(clerkClient, anyId, instanceId);
  } catch {
    const list = await clerkClient.users.getUserList({ externalId: [anyId], limit: 1 });
    const found = Array.isArray(list?.data) ? list.data[0] : Array.isArray(list) ? list[0] : null;
    if (found) {
      clerkUserCache.set(clerkCacheKey(instanceId, found.id), {
        user: found,
        expiresAt: Date.now() + CLERK_USER_CACHE_TTL_MS,
      });
    }
    return found || null;
  }
}

async function verifyLegacyDevEmailOwnership(canonicalId, verifiedEmail) {
  if (!canonicalId || !verifiedEmail) return false;
  const devInstance = authInstanceConfigs.get("development");
  if (!devInstance?.client) return false;
  try {
    const devUser = await resolveClerkUserByAnyId(devInstance.client, canonicalId, "development");
    if (!devUser || devUser.id !== canonicalId) return false;
    const devEmail = getVerifiedPrimaryEmail(devUser);
    return Boolean(devEmail) && devEmail === String(verifiedEmail).trim().toLowerCase();
  } catch {
    return false;
  }
}

async function resolveCanonicalForClerkUser(client, instanceId, clerkUser, fallbackUserId) {
  return resolveCanonicalIdentity({
    client,
    instanceId,
    clerkUser,
    fallbackUserId,
    getIdentityLink,
    isProtectedRecoveryIdentity,
    verifyLegacyDevEmailOwnership,
  });
}

function safeDocIdPart(value) {
  return String(value || "").replace(/[^a-zA-Z0-9_-]/g, "_");
}

function authIdentityDocId(instanceId, clerkUserId) {
  return `authIdentity-${safeDocIdPart(instanceId)}-${safeDocIdPart(clerkUserId)}`;
}

function identityGuardDocId(canonicalId) {
  return `identityGuard-${safeDocIdPart(canonicalId)}`;
}

async function getIdentityLink(client, instanceId, clerkUserId) {
  if (!client || !instanceId || !clerkUserId) return null;
  const id = authIdentityDocId(instanceId, clerkUserId);
  return client.fetch(
    `*[_id == $id][0]{_id, _type, instance, clerkUserId, canonicalId, canonicalDocId, method, linkedAt}`,
    { id },
  );
}

async function resolveClerkUserAcrossInstances(anyId) {
  if (!anyId) return null;
  for (const instance of getConfiguredAuthInstances()) {
    if (!instance.client) continue;
    try {
      const user = await resolveClerkUserByAnyId(instance.client, anyId, instance.id);
      if (user) return { user, instance };
    } catch {
      // Try the next configured Clerk instance.
    }
  }
  return null;
}

function decodeJwtForIssuerSelection(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"),
    );
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}

function findAuthInstanceByIssuer(issuer) {
  const normalized = normalizeIssuer(issuer);
  if (!normalized) return null;
  for (const instance of authInstanceConfigs.values()) {
    if (instance.issuer === normalized) return instance;
  }
  return null;
}

async function verifyClerkTokenForInstance(token, instance) {
  if (!instance || !instance.configured) {
    throw new Error("Clerk instance verification is not configured");
  }
  const payload = await verifyToken(token, {
    ...(instance.secretKey ? { secretKey: instance.secretKey } : {}),
    ...(instance.jwtKey ? { jwtKey: instance.jwtKey } : {}),
    ...(instance.authorizedParties.length ? { authorizedParties: instance.authorizedParties } : {}),
  });
  if (normalizeIssuer(payload?.iss) !== instance.issuer) {
    throw new Error("Token issuer does not match the selected Clerk instance");
  }
  if (!payload?.sub) {
    throw new Error("Token has no subject");
  }
  return payload;
}

async function resolveAuthContext(req) {
  const header = req.headers.authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return null;
  const token = match[1].trim();

  const unverifiedPayload = decodeJwtForIssuerSelection(token);
  const instance = findAuthInstanceByIssuer(unverifiedPayload?.iss);
  if (!instance) {
    throw new Error("Unknown Clerk token issuer");
  }

  const payload = await verifyClerkTokenForInstance(token, instance);
  const clerkUserId = payload.sub;
  if (!clerkUserId) return null;

  const clerkClient = instance.client;
  if (!clerkClient) {
    throw new Error(`Clerk Backend API client is not configured for ${instance.id}`);
  }
  let clerkUser = null;
  try {
    clerkUser = await getCachedClerkUser(clerkClient, clerkUserId, instance.id);
  } catch (error) {
    const upstream = new Error("Authentication service is temporarily unavailable");
    upstream.code = "auth_upstream_unavailable";
    upstream.cause = error;
    throw upstream;
  }
  if (!clerkUser) return null;

  const client = sanityWriteClient();
  const {
    canonicalUserId,
    canonicalDocId: resolvedCanonicalDocId,
    link,
    linkedViaIdentityLink,
    identityStatus,
  } = await resolveCanonicalIdentity({
    client,
    instanceId: instance.id,
    clerkUser,
    fallbackUserId: clerkUserId,
    getIdentityLink,
    isProtectedRecoveryIdentity,
    verifyLegacyDevEmailOwnership,
  });

  // Authoritative permission model: administrator status comes only from the
  // single canonical server-managed Sanity user document selected by the
  // verified identity mapping. Clerk metadata and duplicate documents never
  // grant admin access. Ambiguous matches throw and fail closed.
  let isAdmin = false;
  let canonicalDocId = resolvedCanonicalDocId || null;
  if (client) {
    const docs = await getSanityUserDocs(client, canonicalUserId, { canonicalDocId });
    isAdmin = isAdminFromUserDocs(docs, identityStatus);
    if (!canonicalDocId && docs[0]?._id) canonicalDocId = docs[0]._id;
  }

  return {
    instanceId: instance.id,
    instanceLabel: instance.label,
    issuer: instance.issuer,
    clerkUserId,
    canonicalUserId,
    canonicalDocId,
    identityStatus,
    linkedViaIdentityLink,
    identityLink: link,
    isAdmin,
    clerkUser,
    clerkClient,
    claims: payload,
  };
}

async function attachAuthIfPresent(req, _res, next) {
  try {
    req.auth = await resolveAuthContext(req);
  } catch {
    req.auth = null;
  }
  next();
}

async function requireAuth(req, res, next) {
  try {
    const auth = await resolveAuthContext(req);
    if (!auth) {
      return res.status(401).json({ error: "Authentication required" });
    }
    req.auth = auth;
    next();
  } catch (error) {
    if (String(error?.code || "").startsWith("canonical_profile_")) {
      return res.status(error.statusCode || 409).json({ error: error.message, code: error.code });
    }
    if (error?.code === "auth_upstream_unavailable") {
      return res.status(503).json({
        error: "Authentication service is temporarily unavailable",
        code: "auth_upstream_unavailable",
      });
    }
    return res.status(401).json({ error: "Invalid or expired session token", details: error?.message });
  }
}

function requireAdmin(req, res, next) {
  if (!req.auth) {
    return res.status(401).json({ error: "Authentication required" });
  }
  if (!req.auth.isAdmin) {
    return res.status(403).json({ error: "Administrator access required" });
  }
  next();
}

// --- Sanity export route (admin-authenticated)
app.get("/sanity/export", requireAuth, requireAdmin, async (req, res) => {
  try {
    const { projectId, dataset, token } = getSanityEnv();

    console.log("🔍 [SANITY EXPORT] Request by admin:", req.auth.canonicalUserId);

    const url = `https://${projectId}.api.sanity.io/v2021-06-07/data/export/${dataset}`;
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!response.ok) {
      const text = await response.text();
      return res.status(response.status).send(text);
    }

    res.setHeader("Content-Type", "application/x-ndjson");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="sanity-backup-${new Date()
        .toISOString()
        .split("T")[0]}.ndjson"`
    );

    // Handle the response body properly
    const text = await response.text();
    res.send(text);
  } catch (err) {
    console.error("Sanity export error:", err);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

// Admin media upload for notifications. The client sends the raw file; the
// server verifies the Clerk session + administrator role and signs the Sanity
// asset upload with the server-only token.
app.post(
  "/api/admin/sanity-upload",
  requireAuth,
  requireAdmin,
  express.raw({ type: "*/*", limit: "25mb" }),
  async (req, res) => {
    const client = sanityWriteClient();
    if (!client) return res.status(503).json({ error: "Sanity is not configured" });
    if (!req.body || !req.body.byteLength) {
      return res.status(400).json({ error: "No file data received" });
    }
    const contentType = String(req.get("content-type") || "application/octet-stream");
    const rawName = String(req.get("x-file-name") || "upload");
    const safeName =
      rawName.split(/[\\/]/).pop().replace(/[^a-zA-Z0-9_.-]/g, "").slice(-80) || "upload";
    const isImage = contentType.startsWith("image/");
    try {
      const asset = await client.assets.upload(isImage ? "image" : "file", req.body, {
        filename: safeName,
        contentType,
      });
      res.json({ _id: asset._id, url: asset.url, contentType: asset.mimeType || contentType });
    } catch (error) {
      console.error("❌ [ADMIN UPLOAD] Sanity asset upload failed:", error?.message || error);
      res.status(502).json({ error: "Could not upload the file" });
    }
  },
);
// Stripe secret is server-only (STRIPE_SECRET_KEY). No EXPO_PUBLIC_* fallback.
const STRIPE_SECRET_KEY = getStripeSecretKey();
if (ONLINE_PAYMENTS_ENABLED && !STRIPE_SECRET_KEY) {
  console.error("❌ STRIPE_SECRET_KEY is missing in environment");
  process.exit(1);
}
if (!ONLINE_PAYMENTS_ENABLED) {
  console.log("ℹ️ Online payments are disabled. Stripe endpoints will return HTTP 503.");
} else {
  console.log("🔄 Starting Stripe Payment Server...");
}

// Function to get local IP addresses
const getLocalIPs = () => {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
};

// Log available IP addresses for real device testing
const localIPs = getLocalIPs();
console.log("🌐 Available local IP addresses for real device testing:");
localIPs.forEach(ip => {
  console.log(`   API: http://${ip}:${PORT}`);
  console.log(`   WhatsApp Gateway: http://${ip}:${GATEWAY_PORT}`);
});
console.log("💡 For real devices, use one of these IPs instead of localhost");

// Middleware
// `rawBody` is kept for the WhatsApp webhook, whose HMAC is computed over the
// exact bytes Meta sent — re-serialising the parsed JSON would break it.
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));

// Request logging
app.use((req, res, next) => {
  console.log(`📱 ${new Date().toISOString()} - ${req.method} ${req.url}`);
  next();
});

// ─── Sanity gateway ──────────────────────────────────────────────────────────
// A browser cannot read from *.api.sanity.io unless the page's origin is listed
// in the Sanity project's CORS allowlist, and the Vercel web build is not. The
// web app therefore sends its Sanity HTTP traffic here, and this server signs it
// with the project token. That also stops the browser from ever seeing the token.
//
// Only the data API is reachable — query, export, mutate and single documents.
// Auth, project management and asset endpoints are refused, so the gateway
// cannot be used to mint tokens or touch project settings.
const SANITY_ALLOWED_PATH = /^\/v\d{4}-\d{2}-\d{2}\/(data\/(query|mutate|doc)\/|data\/doc\/)/;
const SANITY_ADMIN_TYPES = new Set([
  "whatsappAdmin",
  "whatsappSettings",
  "announcement",
  "notificationHistory",
  "shippingSchedule",
  "containerShippingSchedule",
  "liveStatus",
  "footer",
  "terms",
  "policy",
  "helpSupport",
  "support",
]);

const SANITY_SERVER_ONLY_USER_FIELDS = new Set([
  "points",
  "transactions",
  "streak",
  "lastRewardDate",
  "referrals",
  "referralBy",
  "isAdmin",
  "isDriver",
]);
const SANITY_IMMUTABLE_USER_FIELDS = new Set(["clerkId", "clerkProdId"]);
const SANITY_SERVER_ONLY_TYPES = new Set([
  "authIdentity",
  "identityGuard",
  "recoveryCode",
  "recoveryState",
  "recoveryAudit",
]);

function idsMatchAuth(auth, ...candidates) {
  const allowed = new Set([auth?.canonicalUserId, auth?.clerkUserId].filter(Boolean));
  return candidates.filter(Boolean).some((value) => allowed.has(value));
}

/**
 * Server-side authorization for Sanity mutations sent through the gateway.
 * Returns an error message when the mutation must be refused, or null.
 *
 * Admins may change anything. Other authenticated users may not touch admin
 * content, may not change server-controlled user fields (points, rewards,
 * permissions, identity links), and may only change documents they own.
 */
async function authorizeSanityMutation(req, body, client) {
  const auth = req.auth;
  if (!auth) return "Authentication required";

  const mutations = Array.isArray(body?.mutations) ? body.mutations : [];
  if (mutations.length === 0) return "Invalid mutation payload";

  // Recovery and identity-link records are written only by server code.
  const protectedIds = new Set();
  for (const mut of mutations) {
    const createDoc = mut?.create || mut?.createIfNotExists || mut?.createOrReplace;
    if (createDoc?._type && SANITY_SERVER_ONLY_TYPES.has(createDoc._type)) {
      return "This content is managed by the server";
    }
    if (mut?.createOrReplace?._id) protectedIds.add(mut.createOrReplace._id);
    if (mut?.createIfNotExists?._id) protectedIds.add(mut.createIfNotExists._id);
    if (mut?.patch?.id) protectedIds.add(mut.patch.id);
    if (mut?.delete?.id) protectedIds.add(mut.delete.id);
  }
  if (protectedIds.size > 0 && client) {
    const protectedDocs = await client.fetch(
      `*[_id in $ids]{_id, _type}`,
      { ids: [...protectedIds] },
    );
    if ((protectedDocs || []).some((doc) => doc?._type && SANITY_SERVER_ONLY_TYPES.has(doc._type))) {
      return "This content is managed by the server";
    }
  }

  if (auth.isAdmin) return null;

  const docIds = new Set();
  const createDocs = [];

  for (const mut of mutations) {
    const createDoc = mut?.create || mut?.createIfNotExists || mut?.createOrReplace;
    if (createDoc) {
      createDocs.push(createDoc);
      if (createDoc._type && SANITY_ADMIN_TYPES.has(createDoc._type)) {
        return "Administrator access required for this content";
      }
      if (createDoc._type === "users") {
        if (!idsMatchAuth(auth, createDoc.clerkId, createDoc.clerkProdId)) {
          return "Cannot create another user's record";
        }
        for (const field of Object.keys(createDoc)) {
          if (SANITY_SERVER_ONLY_USER_FIELDS.has(field)) {
            return `Field ${field} is managed by the server`;
          }
        }
      }
      if (createDoc._type === "friendRequest" && !idsMatchAuth(auth, createDoc.fromUserId)) {
        return "Cannot create a friend request for another user";
      }
      if (createDoc.userId && !idsMatchAuth(auth, createDoc.userId)) {
        return "Cannot create a record for another user";
      }
      if (createDoc._id) docIds.add(createDoc._id);
    }

    const patch = mut?.patch;
    if (patch) {
      if (patch.query) return "Query-based mutations are not allowed";
      if (patch.id) {
        docIds.add(patch.id);
        const opNames = Object.keys(patch).filter(
          (key) => !["id", "ifRevisionID", "query", "params", "options"].includes(key),
        );
        for (const opName of opNames) {
          const op = patch[opName];
          if (!op || typeof op !== "object") continue;
          for (const field of Object.keys(op)) {
            if (
              SANITY_SERVER_ONLY_USER_FIELDS.has(field) ||
              SANITY_IMMUTABLE_USER_FIELDS.has(field)
            ) {
              return `Field ${field} is managed by the server`;
            }
          }
        }
      }
    }

    const del = mut?.delete;
    if (del) {
      if (del.query) return "Query-based deletes are not allowed";
      if (del.id) docIds.add(del.id);
    }
  }

  if (docIds.size > 0 && client) {
    const docs = await client.fetch(
      `*[_id in $ids]{_id, _type, clerkId, clerkProdId, userId, fromUserId, toUserId}`,
      { ids: [...docIds] },
    );
    for (const doc of docs || []) {
      if (doc._type && SANITY_ADMIN_TYPES.has(doc._type)) {
        return "Administrator access required for this content";
      }
      if (doc._type === "users") {
        if (!idsMatchAuth(auth, doc.clerkId, doc.clerkProdId)) {
          return "Cannot modify another user's record";
        }
      } else if (doc._type === "friendRequest") {
        if (!idsMatchAuth(auth, doc.fromUserId, doc.toUserId)) {
          return "Cannot modify another user's friend request";
        }
      } else if (doc.userId && !idsMatchAuth(auth, doc.userId)) {
        return "Cannot modify another user's record";
      }
    }
    for (const createDoc of createDocs) {
      if (!createDoc._id) continue;
      const existing = (docs || []).find((doc) => doc._id === createDoc._id);
      if (
        existing?._type === "users" &&
        !idsMatchAuth(auth, existing.clerkId, existing.clerkProdId)
      ) {
        return "Cannot replace another user's record";
      }
    }
  }

  return null;
}

app.use("/api/sanity", attachAuthIfPresent, async (req, res) => {
  const { projectId, token } = getSanityEnv();

  if (!projectId || !token) {
    return res.status(503).json({ error: "Sanity is not configured on this server" });
  }
  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Mounting strips `/api/sanity`, so this is the Sanity path plus its query.
  const upstreamPath = req.url;
  const cleanPath = upstreamPath.split("?")[0];
  if (!SANITY_ALLOWED_PATH.test(cleanPath)) {
    return res.status(403).json({ error: "Unsupported Sanity endpoint" });
  }

  const isMutation = /\/data\/mutate\//.test(cleanPath);
  const isDocumentRead = /\/data\/doc\//.test(cleanPath);
  if (isMutation) {
    if (!req.auth) {
      return res.status(401).json({ error: "Authentication required for Sanity mutations" });
    }
    const denied = await authorizeSanityMutation(req, req.body, sanityWriteClient());
    if (denied) {
      return res.status(403).json({ error: denied });
    }
  }

  // Read authorization. Sensitive types require a verified session and an
  // allowed ownership query shape; anonymous reads are limited to public CMS.
  let readDecision = null;
  if (!isMutation && !isDocumentRead) {
    const query =
      req.method === "GET" ? req.query?.query : req.body?.query;
    const rawParams =
      req.method === "GET" ? req.query || {} : req.body?.params || {};
    const params = {};
    for (const [key, value] of Object.entries(rawParams)) {
      if (key === "query") continue;
      const name = key.startsWith("$") ? key.slice(1) : key;
      if (typeof value !== "string") continue;
      // @sanity/client sends GET query parameters JSON-encoded ($id="...").
      // Decode string values so ownership checks compare the real ID.
      let decoded = value;
      try {
        const parsed = JSON.parse(value);
        if (typeof parsed === "string") decoded = parsed;
      } catch {
        // Plain unquoted value; keep as-is.
      }
      params[name] = decoded;
    }
    const check = authorizeSanityQueryRead({
      auth: req.auth,
      query: typeof query === "string" ? query : "",
      params,
    });
    if (!check.allow) {
      return res.status(check.status || 403).json({ error: check.error });
    }
    readDecision = check.decision;

    // A direct _id lookup may only target public CMS documents.
    if (readDecision.idLookupIds.length > 0) {
      const client = sanityWriteClient();
      for (const id of readDecision.idLookupIds) {
        const docType = await client
          .fetch(`*[_id == $id][0]._type`, { id })
          .catch(() => "__UNKNOWN__");
        if (docType && !SANITY_PUBLIC_READ_TYPES.has(docType)) {
          return res.status(403).json({ error: "This Sanity read is not allowed" });
        }
      }
    }
  }

  try {
    const upstream = await fetch(`https://${projectId}.api.sanity.io${upstreamPath}`, {
      method: req.method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(req.method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      body: req.method === "POST" ? JSON.stringify(req.body ?? {}) : undefined,
    });

    const body = await upstream.text();

    if (isDocumentRead && upstream.ok && !req.auth?.isAdmin) {
      let doc;
      try {
        doc = JSON.parse(body);
      } catch {
        doc = null;
      }
      const docCheck = authorizeSanityDocumentRead(req.auth, doc);
      if (!docCheck.allow) {
        return res.status(docCheck.status || 403).json({ error: docCheck.error });
      }
    } else if (readDecision && upstream.ok) {
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = null;
      }
      if (parsed && typeof parsed === "object" && "result" in parsed) {
        const denied = validateSanityReadResult({
          auth: req.auth,
          decision: readDecision,
          result: parsed.result,
        });
        if (denied) return res.status(403).json({ error: denied });
      }
    }

    res.status(upstream.status);
    res.setHeader("Content-Type", upstream.headers.get("content-type") || "application/json");
    // Never let a stale proxy response hide freshly published CMS content.
    res.setHeader("Cache-Control", "no-store");
    res.send(body);
  } catch (error) {
    console.error("❌ [SANITY] Gateway request failed:", error.message);
    res.status(502).json({ error: "Sanity request failed" });
  }
});

// Health check
app.get("/health", (req, res) => {
  res.json({ status: "OK", message: "Server is running", timestamp: new Date() });
});

// Stripe payment result pages (used as WebView redirect targets)
app.get("/payment-success", (req, res) => {
  const { points, amount, session_id } = req.query;
  res.send(`<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Betalning genomf\u00f6rd</title></head><body style="background:#0a0a0a;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;font-family:sans-serif;margin:0;"><div style="text-align:center;padding:40px;"><div style="font-size:64px;margin-bottom:16px;">\u2705</div><h1 style="color:#fff;font-size:24px;margin-bottom:8px;">Betalning genomf\u00f6rd!</h1><p style="color:#9ca3af;font-size:16px;">Din betalning har bekr\u00e4ftats.</p></div></body></html>`);
});

app.get("/payment-cancel", (req, res) => {
  res.send(`<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Avbruten</title></head><body style="background:#0a0a0a;display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;font-family:sans-serif;margin:0;"><div style="text-align:center;padding:40px;"><div style="font-size:64px;margin-bottom:16px;">\u274c</div><h1 style="color:#fff;font-size:24px;margin-bottom:8px;">Betalning avbruten</h1><p style="color:#9ca3af;font-size:16px;">Betalningen avbr\u00f6ts. Stäng detta f\u00f6nster.</p></div></body></html>`);
});

function sanitizeTransactions(list) {
  return (Array.isArray(list) ? list : [])
    .filter((tx) => tx && typeof tx === "object")
    .slice(0, 50);
}

async function syncClerkMetadataBestEffort(clerkClient, anyUserId, patch, instanceId) {
  if (!clerkClient || !anyUserId || !instanceId) return;
  try {
    const clerkUser = await resolveClerkUserByAnyId(clerkClient, anyUserId, instanceId);
    if (!clerkUser) return;
    await clerkClient.users.updateUser(clerkUser.id, {
      unsafeMetadata: {
        ...(clerkUser.unsafeMetadata || {}),
        ...patch,
      },
    });
    clerkUserCache.delete(clerkCacheKey(instanceId, clerkUser.id));
  } catch (error) {
    console.warn("⚠️ [CLERK] Metadata sync skipped:", error?.message || error);
  }
}

async function syncClerkMetadataAcrossInstancesBestEffort(anyId, patch) {
  if (!anyId) return;
  const synced = new Set();
  for (const instance of getConfiguredAuthInstances()) {
    if (!instance.client) continue;
    try {
      const clerkUser = await resolveClerkUserByAnyId(instance.client, anyId, instance.id);
      if (!clerkUser) continue;
      const key = clerkCacheKey(instance.id, clerkUser.id);
      if (synced.has(key)) continue;
      synced.add(key);
      await syncClerkMetadataBestEffort(instance.client, clerkUser.id, patch, instance.id);
    } catch {
      // Best effort only; Sanity remains authoritative.
    }
  }

  // A recovered Apple user may have a linked Production identity in addition
  // to the imported Production account. Keep the active linked user's
  // metadata in sync without touching any Development account.
  const client = sanityWriteClient();
  const productionClient = getClerkClient("production");
  if (!client || !productionClient) return;
  try {
    const links = await client.fetch(
      `*[_type == "authIdentity" && instance == "production" && canonicalId == $c]{clerkUserId}`,
      { c: anyId },
    );
    for (const link of links || []) {
      if (!link?.clerkUserId) continue;
      const key = clerkCacheKey("production", link.clerkUserId);
      if (synced.has(key)) continue;
      synced.add(key);
      await syncClerkMetadataBestEffort(productionClient, link.clerkUserId, patch, "production");
    }
  } catch {
    // Best effort only.
  }
}

async function updateSanityWalletDocs(client, docs, patch) {
  for (const doc of docs) {
    await client.patch(doc._id).set(patch).commit();
  }
}

const WALLET_IDEMPOTENCY_RE = /^[A-Za-z0-9_.:-]{8,120}$/;

function normalizeWalletIdempotencyKey(value) {
  if (value === undefined || value === null || value === "") return { key: "" };
  if (typeof value !== "string") return { error: "idempotencyKey must be a string" };
  const key = value.trim();
  if (!WALLET_IDEMPOTENCY_RE.test(key)) {
    return { error: "idempotencyKey must be 8-120 characters using letters, numbers, _, ., : or -" };
  }
  return { key };
}

function findWalletTransaction(transactions, id) {
  if (!id || !Array.isArray(transactions)) return null;
  return transactions.find((tx) => tx && typeof tx === "object" && tx.id === id) || null;
}

function isSanityWriteConflict(error) {
  const status = Number(error?.statusCode || error?.status || error?.response?.statusCode);
  if (status === 409) return true;
  const text = `${error?.name || ""} ${error?.message || ""}`.toLowerCase();
  return text.includes("conflict") || text.includes("revision");
}

async function patchWalletPrimaryDoc(client, primary, patch) {
  let mutation = client.patch(primary._id);
  if (primary._rev) mutation = mutation.ifRevisionId(primary._rev);
  return mutation.set(patch).commit();
}

// Server-authoritative, idempotent profile bootstrap. The canonical Clerk ID
// comes only from the verified session token (external_id for migrated users,
// otherwise the Production user ID). The client cannot choose another user ID.
app.post("/api/users/ensure", requireAuth, async (req, res) => {
  try {
    const client = sanityWriteClient();
    if (!client) return res.status(503).json({ error: "Sanity is not configured" });

    const allowNewRelayProfile = req.body?.newRelayAccount === true;
    const { primary, all } = await ensureSanityUserDoc(
      client,
      req.auth.canonicalUserId,
      req.auth.clerkUser,
      req.auth.identityStatus,
      { allowNewRelayProfile, canonicalDocId: req.auth.canonicalDocId },
    );
    return res.json({
      success: true,
      user: {
        _id: primary._id,
        clerkId: primary.clerkId || req.auth.canonicalUserId,
        clerkProdId: primary.clerkProdId || null,
        email: primary.email || "",
      },
      userDocumentCount: all.length,
    });
  } catch (error) {
    if (
      error?.code === "recovery_required" ||
      error?.code === "owner_assisted_required" ||
      String(error?.code || "").startsWith("canonical_profile_")
    ) {
      return res.status(error.statusCode || 409).json({ error: error.message, code: error.code });
    }
    console.error("❌ [USERS] Ensure profile error:", error?.message || error);
    return res.status(500).json({ error: "Could not ensure user profile" });
  }
});

// Authoritative session/privilege status for the client. The server verifies
// the Clerk token and reads administrator status from Sanity only.
app.get("/api/auth/session", requireAuth, (req, res) => {
  return res.json({
    success: true,
    instance: req.auth.instanceId,
    clerkUserId: req.auth.clerkUserId,
    canonicalUserId: req.auth.canonicalUserId,
    canonicalDocId: req.auth.canonicalDocId || null,
    linked: req.auth.linkedViaIdentityLink === true,
    identityStatus: req.auth.identityStatus || "unknown",
    isAdmin: req.auth.isAdmin === true,
  });
});

// ─── Apple Private Relay secure recovery and relinking ───────────────────────
// Two verified paths exist:
// 1. A one-time recovery code issued from an authenticated Development
//    session, then claimed from an authenticated Production session.
// 2. A legacy-account browser verification: the user signs in to Clerk
//    Development in a browser, proves the Production session in the app, and
//    only then does the server create the one-to-one identity link.

const PROTECTED_CANONICAL_IDS = new Set(
  (process.env.RECOVERY_PROTECTED_CANONICAL_IDS || "user_3DMiZghOWrSuQa1JevGjCHjgxb4")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);
const PROTECTED_PRODUCTION_IDS = new Set(
  (process.env.RECOVERY_PROTECTED_PRODUCTION_IDS || "user_3O7MmifhNysbNY9SWrWZRZT0ump")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);
const RECOVERY_CODE_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const RECOVERY_STATE_TTL_MS = 15 * 60 * 1000;
const RECOVERY_COMPLETION_TTL_MS = 15 * 60 * 1000;
const RECOVERY_MAX_COMBINED_FAILURES = 8;
const recoveryRateBuckets = new Map();
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function getRequestIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.ip || req.socket?.remoteAddress || "unknown";
}

function takeRecoveryAttempt(key) {
  const now = Date.now();
  const bucket = recoveryRateBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    const fresh = { count: 1, resetAt: now + RECOVERY_STATE_TTL_MS };
    recoveryRateBuckets.set(key, fresh);
    return true;
  }
  bucket.count += 1;
  return bucket.count <= RECOVERY_MAX_COMBINED_FAILURES;
}

function clearRecoveryAttempts(key) {
  recoveryRateBuckets.delete(key);
}

function getPublicServerUrl(req) {
  const configured =
    process.env.PUBLIC_SERVER_URL ||
    process.env.SERVER_PUBLIC_URL ||
    process.env.EXPO_PUBLIC_SERVER_URL ||
    "";
  if (configured.trim()) return configured.trim().replace(/\/+$/, "");
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https")
    .split(",")[0]
    .trim();
  const host = req.headers["x-forwarded-host"] || req.get("host");
  return `${proto}://${host}`;
}

function hashRecoverySecret(value) {
  const normalized = String(value || "");
  const pepper = process.env.RECOVERY_CODE_PEPPER || process.env.RECOVERY_SECRET_PEPPER || "";
  if (pepper) {
    return crypto.createHmac("sha256", pepper).update(normalized).digest("hex");
  }
  return crypto.createHash("sha256").update(normalized).digest("hex");
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

function generateRecoveryCode() {
  let raw = "";
  for (let i = 0; i < 32; i += 1) {
    raw += RECOVERY_ALPHABET[crypto.randomInt(0, RECOVERY_ALPHABET.length)];
  }
  return raw.match(/.{1,4}/g).join("-");
}

function normalizeRecoveryCode(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function isProtectedRecoveryIdentity({ canonicalId, productionClerkUserId }) {
  return (
    (canonicalId && PROTECTED_CANONICAL_IDS.has(canonicalId)) ||
    (productionClerkUserId && PROTECTED_PRODUCTION_IDS.has(productionClerkUserId))
  );
}

async function findProductionUserByExternalId(productionClient, canonicalId) {
  if (!productionClient || !canonicalId) return null;
  try {
    const list = await productionClient.users.getUserList({ externalId: [canonicalId], limit: 1 });
    return Array.isArray(list?.data) ? list.data[0] || null : Array.isArray(list) ? list[0] || null : null;
  } catch (error) {
    console.warn("⚠️ [RECOVERY] Imported user lookup failed:", error?.message || error);
    return null;
  }
}

async function getProductionUserById(productionClient, productionClerkUserId) {
  if (!productionClient || !productionClerkUserId) return null;
  try {
    return await getCachedClerkUser(productionClient, productionClerkUserId, "production");
  } catch {
    return null;
  }
}

async function isAdminCanonicalUser(client, canonicalId, canonicalDocId = null) {
  if (!client || !canonicalId) return false;
  try {
    const docs = await getSanityUserDocs(client, canonicalId, { canonicalDocId });
    return isAdminFromUserDocs(docs, "linked");
  } catch {
    // Ambiguous or unresolved admin checks fail closed and require owner review.
    return true;
  }
}

async function hasMeaningfulProductionUserData(client, productionClerkUserId) {
  if (!client || !productionClerkUserId) return true;
  const userDocs = await client.fetch(
    `*[_type == "users" && (clerkId == $p || clerkProdId == $p)]{_id, points, transactions, referrals, referralBy, isAdmin, isDriver, streak, lastRewardDate}`,
    { p: productionClerkUserId },
  );
  for (const doc of userDocs || []) {
    if (Number(doc?.points || 0) > 0) return true;
    if (Array.isArray(doc?.transactions) && doc.transactions.length > 0) return true;
    if (Array.isArray(doc?.referrals) && doc.referrals.length > 0) return true;
    if (doc?.referralBy) return true;
    if (doc?.isAdmin === true || doc?.isDriver === true) return true;
    if (Number(doc?.streak || 0) > 0 || doc?.lastRewardDate) return true;
  }
  const linkedDocs = await client.fetch(
    `*[_type != "users" && (userId == $p || fromUserId == $p || toUserId == $p || senderId == $p || recipientId == $p || clerkId == $p || clerkProdId == $p)][0...1]{_id}`,
    { p: productionClerkUserId },
  );
  return Array.isArray(linkedDocs) && linkedDocs.length > 0;
}

async function syncProductionCanonicalMetadata(productionClient, productionClerkUserId, canonicalId) {
  if (!productionClient) return false;
  try {
    const current = await productionClient.users.getUser(productionClerkUserId);
    await productionClient.users.updateUser(productionClerkUserId, {
      publicMetadata: {
        ...(current?.publicMetadata || {}),
        canonicalUserId: canonicalId,
      },
    });
    clerkUserCache.delete(clerkCacheKey("production", productionClerkUserId));
    return true;
  } catch (error) {
    console.warn("⚠️ [RECOVERY] Canonical metadata sync failed:", error?.message || error);
    return false;
  }
}

async function linkProductionIdentity({
  client,
  productionClient,
  productionClerkUserId,
  canonicalId,
  method,
  importedUser,
  recoveryCodeId,
  recoveryStateId,
  requestIp,
}) {
  const nowIso = new Date().toISOString();
  const linkId = authIdentityDocId("production", productionClerkUserId);
  const guardId = identityGuardDocId(canonicalId);
  const auditId = `recoveryAudit-${crypto.randomUUID()}`;
  const canonicalDocs = await getSanityUserDocs(client, canonicalId);
  if (canonicalDocs.length !== 1) {
    throw new Error("Canonical Sanity profile is missing or ambiguous; owner review required");
  }
  const canonicalDocId = canonicalDocs[0]._id;

  let transaction = client
    .transaction()
    .create({
      _id: linkId,
      _type: "authIdentity",
      instance: "production",
      clerkUserId: productionClerkUserId,
      canonicalId,
      canonicalDocId,
      method,
      linkedAt: nowIso,
      importedClerkUserId: importedUser.id,
    })
    .create({
      _id: guardId,
      _type: "identityGuard",
      canonicalId,
      canonicalDocId,
      productionClerkUserId,
      method,
      linkedAt: nowIso,
    })
    .create({
      _id: auditId,
      _type: "recoveryAudit",
      event: "identity_linked",
      productionClerkUserId,
      canonicalId,
      canonicalDocId,
      method,
      linkedAt: nowIso,
      requestIp: requestIp || "unknown",
      ...(recoveryCodeId ? { recoveryCodeId } : {}),
      ...(recoveryStateId ? { recoveryStateId } : {}),
    });

  if (recoveryCodeId) {
    transaction = transaction.patch(recoveryCodeId, {
      set: {
        usedAt: nowIso,
        usedByProductionClerkUserId: productionClerkUserId,
        linkedCanonicalId: canonicalId,
      },
    });
  }
  if (recoveryStateId) {
    transaction = transaction.patch(recoveryStateId, {
      set: {
        usedAt: nowIso,
        linkedCanonicalId: canonicalId,
      },
    });
  }

  await transaction.commit();

  // Keep the pre-link Production profile document as an explicitly linked
  // placeholder. Never merge or delete it.
  const placeholderDocs = await client
    .fetch(`*[_type == "users" && (clerkId == $p || clerkProdId == $p)]{_id}`, {
      p: productionClerkUserId,
    })
    .catch(() => []);
  for (const doc of placeholderDocs || []) {
    await client
      .patch(doc._id)
      .set({
        recoveryPlaceholder: true,
        linkedToCanonicalId: canonicalId,
        linkedAt: nowIso,
      })
      .commit()
      .catch(() => {});
  }

  const metadataSynced = await syncProductionCanonicalMetadata(
    productionClient,
    productionClerkUserId,
    canonicalId,
  );

  try {
    await ensureSanityUserDoc(client, canonicalId, importedUser, "linked", { canonicalDocId });
  } catch (error) {
    console.warn("⚠️ [RECOVERY] Canonical profile ensure failed:", error?.message || error);
  }

  return { canonicalId, canonicalDocId, metadataSynced, auditId };
}

async function findActiveRecoveryCode(client, normalizedCode) {
  if (!client || !normalizedCode) return null;
  const codeHash = hashRecoverySecret(normalizedCode);
  const doc = await client.fetch(
    `*[_type == "recoveryCode" && codeHash == $hash][0]{_id, _rev, _type, codeHash, canonicalId, issuedToClerkId, issuedInstance, createdAt, expiresAt, usedAt, attemptCount, usedByProductionClerkUserId}`,
    { hash: codeHash },
  );
  if (!doc) return null;
  if (!timingSafeHexEqual(doc.codeHash, codeHash)) return null;
  return doc;
}

app.post("/api/recovery/code/issue", requireAuth, async (req, res) => {
  try {
    if (req.auth.instanceId !== "development") {
      return res.status(400).json({ error: "Recovery codes are issued from the existing Development account only" });
    }
    if (isProtectedRecoveryIdentity({ canonicalId: req.auth.canonicalUserId })) {
      return res.status(403).json({ error: "This account requires owner-assisted recovery", code: "protected_account" });
    }
    if (await isAdminCanonicalUser(sanityWriteClient(), req.auth.canonicalUserId, req.auth.canonicalDocId)) {
      return res.status(403).json({ error: "This account requires owner-assisted recovery", code: "admin_manual_review" });
    }

    const client = sanityWriteClient();
    if (!client) return res.status(503).json({ error: "Sanity is not configured" });

    const code = generateRecoveryCode();
    const normalizedCode = normalizeRecoveryCode(code);
    const codeHash = hashRecoverySecret(normalizedCode);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + RECOVERY_CODE_TTL_MS).toISOString();
    const canonicalId = req.auth.canonicalUserId;
    const codeDocId = `recoveryCode-${safeDocIdPart(canonicalId)}`;

    await client.createOrReplace({
      _id: codeDocId,
      _type: "recoveryCode",
      codeHash,
      canonicalId,
      issuedToClerkId: req.auth.clerkUserId,
      issuedInstance: req.auth.instanceId,
      createdAt: now.toISOString(),
      expiresAt,
      usedAt: null,
      attemptCount: 0,
    });
    await client
      .createIfNotExists({
        _id: `recoveryAudit-${crypto.randomUUID()}`,
        _type: "recoveryAudit",
        event: "recovery_code_issued",
        canonicalId,
        issuedByClerkId: req.auth.clerkUserId,
        issuedInstance: req.auth.instanceId,
        createdAt: now.toISOString(),
        expiresAt,
      })
      .catch(() => {});

    return res.json({ success: true, code, expiresAt });
  } catch (error) {
    console.error("❌ [RECOVERY] Code issue error:", error?.message || error);
    return res.status(500).json({ error: "Could not issue recovery code" });
  }
});

app.post("/api/recovery/code/claim", requireAuth, async (req, res) => {
  try {
    if (req.auth.instanceId !== "production") {
      return res.status(400).json({ error: "Sign in with your new Production account first" });
    }
    const client = sanityWriteClient();
    const productionClient = getClerkClient("production");
    if (!client || !productionClient) {
      return res.status(503).json({ error: "Server auth/database is not configured" });
    }

    const productionClerkUserId = req.auth.clerkUserId;
    if (
      !canUseSelfServiceRecovery({
        identityStatus: req.auth.identityStatus,
        linkedViaIdentityLink: req.auth.linkedViaIdentityLink,
      })
    ) {
      return res.status(409).json({ error: "This account is already linked to an existing account" });
    }
    if (isProtectedRecoveryIdentity({ productionClerkUserId })) {
      return res.status(403).json({ error: "This account requires owner-assisted recovery", code: "protected_account" });
    }
    if (!takeRecoveryAttempt(`claim:${productionClerkUserId}`)) {
      return res.status(429).json({ error: "Too many recovery attempts. Try again later." });
    }

    const normalizedCode = normalizeRecoveryCode(req.body?.code);
    if (normalizedCode.length !== 32 || !/^[A-Z0-9]+$/.test(normalizedCode)) {
      return res.status(400).json({ error: "Invalid recovery code" });
    }
    const codeDoc = await findActiveRecoveryCode(client, normalizedCode);
    if (!codeDoc) {
      return res.status(400).json({ error: "Invalid recovery code" });
    }
    const canonicalId = typeof codeDoc.canonicalId === "string" ? codeDoc.canonicalId.trim() : "";
    if (!canonicalId) return res.status(400).json({ error: "Invalid recovery code" });
    if (isProtectedRecoveryIdentity({ canonicalId, productionClerkUserId })) {
      return res.status(403).json({ error: "This account requires owner-assisted recovery", code: "protected_account" });
    }
    if (codeDoc.usedAt) {
      return res.status(409).json({ error: "Recovery code has already been used" });
    }
    if (!codeDoc.expiresAt || Date.parse(codeDoc.expiresAt) <= Date.now()) {
      return res.status(410).json({ error: "Recovery code has expired" });
    }
    if (Number(codeDoc.attemptCount || 0) >= RECOVERY_MAX_COMBINED_FAILURES) {
      return res.status(429).json({ error: "Too many recovery attempts. Request a new code." });
    }
    if (await isAdminCanonicalUser(client, canonicalId)) {
      return res.status(403).json({ error: "This account requires owner-assisted recovery", code: "admin_manual_review" });
    }

    const existingLink = await getIdentityLink(client, "production", productionClerkUserId);
    if (existingLink) {
      return res.status(409).json({ error: "This account is already linked to an existing account" });
    }
    const existingGuard = await client.fetch(`*[_id == $id][0]{_id}`, {
      id: identityGuardDocId(canonicalId),
    });
    if (existingGuard) {
      return res.status(409).json({ error: "This existing account is already linked to another Production account" });
    }
    if (await hasMeaningfulProductionUserData(client, productionClerkUserId)) {
      return res.status(409).json({ error: "This Production account already has activity. Contact support for manual review.", code: "manual_review_required" });
    }
    const importedUser = await findProductionUserByExternalId(productionClient, canonicalId);
    if (!importedUser) {
      return res.status(409).json({ error: "The imported Production account is not ready yet. Try again after migration completes.", code: "target_not_ready" });
    }

    let linkResult;
    try {
      linkResult = await linkProductionIdentity({
        client,
        productionClient,
        productionClerkUserId,
        canonicalId,
        method: "recovery_code",
        importedUser,
        recoveryCodeId: codeDoc._id,
        requestIp: getRequestIp(req),
      });
    } catch (error) {
      // Increment attempts on lock/collision errors. Never includes the code.
      await client.patch(codeDoc._id, { set: { attemptCount: Number(codeDoc.attemptCount || 0) + 1 } }).commit().catch(() => {});
      console.warn("⚠️ [RECOVERY] Code claim conflict:", error?.message || error);
      return res.status(409).json({ error: "Could not link this account. It may already be linked. Contact support if this repeats." });
    }

    clearRecoveryAttempts(`claim:${productionClerkUserId}`);
    return res.json({
      success: true,
      canonicalUserId: linkResult.canonicalId,
      metadataSynced: linkResult.metadataSynced,
    });
  } catch (error) {
    console.error("❌ [RECOVERY] Code claim error:", error?.message || error);
    return res.status(500).json({ error: "Could not claim recovery code" });
  }
});

app.get("/api/recovery/status", requireAuth, async (req, res) => {
  try {
    if (req.auth.instanceId === "production" && req.auth.linkedViaIdentityLink) {
      await syncProductionCanonicalMetadata(
        req.auth.clerkClient,
        req.auth.clerkUserId,
        req.auth.canonicalUserId,
      );
    }
    const identityStatus = req.auth.identityStatus || "unknown";
    return res.json({
      success: true,
      instance: req.auth.instanceId,
      clerkUserId: req.auth.clerkUserId,
      canonicalUserId: req.auth.canonicalUserId,
      linked: req.auth.linkedViaIdentityLink === true,
      identityStatus,
      recoveryAvailable: canUseSelfServiceRecovery({
        identityStatus,
        linkedViaIdentityLink: req.auth.linkedViaIdentityLink,
      }),
    });
  } catch (error) {
    console.error("❌ [RECOVERY] Status error:", error?.message || error);
    return res.status(500).json({ error: "Could not read recovery status" });
  }
});

app.post("/api/recovery/legacy/start", requireAuth, async (req, res) => {
  try {
    if (req.auth.instanceId !== "production") {
      return res.status(400).json({ error: "Sign in with your Production account first" });
    }
    if (
      !canUseSelfServiceRecovery({
        identityStatus: req.auth.identityStatus,
        linkedViaIdentityLink: req.auth.linkedViaIdentityLink,
      })
    ) {
      return res.status(409).json({ error: "This account is already linked to an existing account" });
    }
    const productionClerkUserId = req.auth.clerkUserId;
    if (isProtectedRecoveryIdentity({ productionClerkUserId })) {
      return res.status(403).json({ error: "This account requires owner-assisted recovery", code: "protected_account" });
    }
    const client = sanityWriteClient();
    if (!client) return res.status(503).json({ error: "Sanity is not configured" });
    if (await hasMeaningfulProductionUserData(client, productionClerkUserId)) {
      return res.status(409).json({ error: "This Production account already has activity. Contact support for manual review.", code: "manual_review_required" });
    }

    const state = crypto.randomBytes(32).toString("base64url");
    const stateHash = hashRecoverySecret(state);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + RECOVERY_STATE_TTL_MS).toISOString();
    const stateDocId = `recoveryState-${safeDocIdPart(stateHash)}`;
    await client.createIfNotExists({
      _id: stateDocId,
      _type: "recoveryState",
      stateHash,
      productionClerkUserId,
      createdAt: now.toISOString(),
      expiresAt,
      usedAt: null,
      preparedAt: null,
    });

    const legacyUrl = `${getPublicServerUrl(req)}/recovery/legacy?state=${encodeURIComponent(state)}`;
    return res.json({ success: true, legacyUrl, expiresAt });
  } catch (error) {
    console.error("❌ [RECOVERY] Legacy start error:", error?.message || error);
    return res.status(500).json({ error: "Could not start legacy account verification" });
  }
});

app.get("/recovery/legacy", async (req, res) => {
  const devInstance = getAuthInstanceConfig("development");
  const publishableKey = devInstance?.publishableKey || "";
  if (!devInstance?.configured || !publishableKey) {
    return res.status(503).send("Recovery verification is not configured.");
  }
  const scriptUrl = `${devInstance.issuer}/npm/@clerk/clerk-js@5/dist/clerk.browser.js`;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  return res.send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Verify existing Tunisiska account</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f8fafc;color:#0f172a;margin:0;padding:24px;line-height:1.5}.card{max-width:520px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:18px;padding:24px;box-shadow:0 8px 24px rgba(15,23,42,.08)}h1{font-size:22px;margin:0 0 8px}p{color:#475569}.status{margin:16px 0;padding:12px;border-radius:10px;background:#f1f5f9;font-size:14px}button{background:#f2761b;color:#fff;border:0;border-radius:12px;padding:12px 16px;font-size:15px;font-weight:600;width:100%;margin-top:12px;cursor:pointer}button:disabled{opacity:.5}.result{margin-top:16px;padding:14px;border-radius:12px;background:#ecfdf5;border:1px solid #a7f3d0}.code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:15px;word-break:break-all;background:#fff;border:1px solid #cbd5e1;border-radius:8px;padding:10px;margin:8px 0}.link{display:block;text-align:center;background:#0f172a;color:#fff;text-decoration:none;border-radius:12px;padding:12px 16px;font-weight:600;margin-top:12px}.small{font-size:12px;color:#64748b}</style></head>
<body><div class="card"><h1>Verify your existing account</h1><p>Sign in to the account you used before the migration. This proves you own the old account. Do not share this page or the verification code with anyone.</p><div id="signin"></div><div id="status" class="status">Loading sign-in...</div><button id="continue" hidden>Continue account recovery</button><div id="result" class="result" hidden><strong>Verification complete</strong><p>Return to the Tunisiska app and confirm the link. If the button does not open the app, copy the verification code and paste it in the app.</p><div id="code" class="code"></div><a id="returnLink" class="link" href="#">Return to Tunisiska app</a><p class="small">The verification code expires in 15 minutes and works once.</p></div></div>
<script async crossorigin="anonymous" data-clerk-publishable-key="${String(publishableKey).replace(/"/g, "&quot;")}" src="${scriptUrl}" type="text/javascript"></script>
<script>
window.addEventListener("load", async function () {
  const statusEl = document.getElementById("status");
  const continueBtn = document.getElementById("continue");
  const resultEl = document.getElementById("result");
  const codeEl = document.getElementById("code");
  const returnLink = document.getElementById("returnLink");
  const state = new URLSearchParams(window.location.search).get("state");
  if (!state) { statusEl.textContent = "Missing recovery state. Start again from the app."; return; }
  try {
    const clerk = window.Clerk;
    if (!clerk) throw new Error("Sign-in component did not load. Try again.");
    await clerk.load();
    async function showContinue() {
      if (!clerk.user) return;
      statusEl.textContent = "Signed in to the existing account. Continue to verify it for recovery.";
      continueBtn.hidden = false;
    }
    if (clerk.user) {
      await showContinue();
    } else {
      statusEl.textContent = "Sign in with the existing account you used before the migration.";
      clerk.mountSignIn(document.getElementById("signin"), {
        afterSignInUrl: window.location.href,
        afterSignUpUrl: window.location.href,
        signUpUrl: null,
      });
      if (clerk.user) await showContinue();
    }
    continueBtn.addEventListener("click", async function () {
      continueBtn.disabled = true;
      statusEl.textContent = "Verifying...";
      try {
        const session = clerk.session || (clerk.client && clerk.client.sessions && clerk.client.sessions[0]);
        if (!session) throw new Error("No active session found. Sign in again.");
        const token = await session.getToken();
        if (!token) throw new Error("Could not read the session token. Sign in again.");
        const response = await fetch("/api/recovery/legacy/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ state, token }),
        });
        const payload = await response.json().catch(function () { return {}; });
        if (!response.ok) throw new Error(payload.error || "Verification failed");
        codeEl.textContent = payload.completionCode;
        returnLink.href = payload.deepLink;
        resultEl.hidden = false;
        statusEl.textContent = "Old account verified. Return to the app to finish.";
      } catch (error) {
        statusEl.textContent = error && error.message ? error.message : "Verification failed";
        continueBtn.disabled = false;
      }
    });
  } catch (error) {
    statusEl.textContent = error && error.message ? error.message : "Sign-in could not start";
  }
});
</script></body></html>`);
});

app.post("/api/recovery/legacy/verify", async (req, res) => {
  try {
    const state = typeof req.body?.state === "string" ? req.body.state.trim() : "";
    const devToken = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    if (!state || !devToken) return res.status(400).json({ error: "Missing recovery state or token" });
    if (!takeRecoveryAttempt(`legacy-verify:${getRequestIp(req)}`)) {
      return res.status(429).json({ error: "Too many verification attempts. Try again later." });
    }
    const devInstance = getAuthInstanceConfig("development");
    const productionClient = getClerkClient("production");
    const client = sanityWriteClient();
    if (!devInstance?.configured || !devInstance.client || !productionClient || !client) {
      return res.status(503).json({ error: "Recovery verification is not configured" });
    }

    const stateHash = hashRecoverySecret(state);
    const stateDocId = `recoveryState-${safeDocIdPart(stateHash)}`;
    const stateDoc = await client.fetch(
      `*[_id == $id][0]{_id, _rev, _type, stateHash, productionClerkUserId, createdAt, expiresAt, usedAt, preparedAt, completionTokenHash, completionExpiresAt}`,
      { id: stateDocId },
    );
    if (!stateDoc) return res.status(400).json({ error: "Recovery session is invalid or expired" });
    if (stateDoc.usedAt) return res.status(409).json({ error: "This recovery session has already been completed" });
    if (!stateDoc.expiresAt || Date.parse(stateDoc.expiresAt) <= Date.now()) {
      return res.status(410).json({ error: "Recovery session has expired. Start again from the app." });
    }

    const unverifiedDevPayload = decodeJwtForIssuerSelection(devToken);
    if (findAuthInstanceByIssuer(unverifiedDevPayload?.iss)?.id !== "development") {
      return res.status(401).json({ error: "Use an existing Development account to verify" });
    }
    const devPayload = await verifyClerkTokenForInstance(devToken, devInstance).catch(() => null);
    if (!devPayload?.sub) return res.status(401).json({ error: "Invalid Development session token" });
    const devUser = await getCachedClerkUser(devInstance.client, devPayload.sub, "development").catch(() => null);
    if (!devUser) return res.status(401).json({ error: "Development account was not found" });

    const developmentCanonical = await resolveCanonicalForClerkUser(
      client,
      "development",
      devUser,
      devPayload.sub,
    );
    const canonicalId = developmentCanonical.canonicalUserId;
    const productionClerkUserId = stateDoc.productionClerkUserId;
    if (isProtectedRecoveryIdentity({ canonicalId, productionClerkUserId })) {
      return res.status(403).json({ error: "This account requires owner-assisted recovery", code: "protected_account" });
    }
    if (await isAdminCanonicalUser(client, canonicalId, developmentCanonical.canonicalDocId)) {
      return res.status(403).json({ error: "This account requires owner-assisted recovery", code: "admin_manual_review" });
    }
    if (await hasMeaningfulProductionUserData(client, productionClerkUserId)) {
      return res.status(409).json({ error: "This Production account already has activity. Contact support for manual review.", code: "manual_review_required" });
    }

    const completionToken = crypto.randomBytes(24).toString("hex");
    const completionTokenHash = hashRecoverySecret(completionToken);
    const now = new Date();
    const completionExpiresAt = new Date(now.getTime() + RECOVERY_COMPLETION_TTL_MS).toISOString();
    await client
      .patch(stateDocId)
      .set({
        preparedAt: now.toISOString(),
        developmentClerkUserId: devUser.id,
        canonicalId,
        completionTokenHash,
        completionExpiresAt,
      })
      .commit();

    clearRecoveryAttempts(`legacy-verify:${getRequestIp(req)}`);
    const deepLink = `tunisiska-mega-service:///recovery-complete?token=${encodeURIComponent(completionToken)}`;
    return res.json({ success: true, completionCode: completionToken, deepLink, expiresAt: completionExpiresAt });
  } catch (error) {
    console.error("❌ [RECOVERY] Legacy verify error:", error?.message || error);
    return res.status(500).json({ error: "Could not verify old account" });
  }
});

app.post("/api/recovery/legacy/complete", requireAuth, async (req, res) => {
  try {
    if (req.auth.instanceId !== "production") {
      return res.status(400).json({ error: "Sign in with your Production account first" });
    }
    if (
      !canUseSelfServiceRecovery({
        identityStatus: req.auth.identityStatus,
        linkedViaIdentityLink: req.auth.linkedViaIdentityLink,
      })
    ) {
      return res.status(409).json({ error: "This account is already linked to an existing account" });
    }
    const completionToken =
      typeof req.body?.completionCode === "string" ? req.body.completionCode.trim().toLowerCase() : "";
    if (!/^[a-f0-9]{48}$/.test(completionToken)) {
      return res.status(400).json({ error: "Invalid verification code" });
    }
    if (!takeRecoveryAttempt(`legacy-complete:${req.auth.clerkUserId}`)) {
      return res.status(429).json({ error: "Too many recovery attempts. Try again later." });
    }
    const client = sanityWriteClient();
    const productionClient = getClerkClient("production");
    if (!client || !productionClient) {
      return res.status(503).json({ error: "Server auth/database is not configured" });
    }
    const completionTokenHash = hashRecoverySecret(completionToken);
    const stateDoc = await client.fetch(
      `*[_type == "recoveryState" && completionTokenHash == $hash][0]{_id, _rev, _type, productionClerkUserId, developmentClerkUserId, canonicalId, completionTokenHash, completionExpiresAt, usedAt, preparedAt}`,
      { hash: completionTokenHash },
    );
    if (!stateDoc || !timingSafeHexEqual(stateDoc.completionTokenHash || "", completionTokenHash)) {
      return res.status(400).json({ error: "Invalid verification code" });
    }
    if (stateDoc.productionClerkUserId !== req.auth.clerkUserId) {
      return res.status(403).json({ error: "This verification code belongs to another Production account", code: "account_mismatch" });
    }
    if (stateDoc.usedAt) return res.status(409).json({ error: "This verification code has already been used" });
    if (!stateDoc.completionExpiresAt || Date.parse(stateDoc.completionExpiresAt) <= Date.now()) {
      return res.status(410).json({ error: "This verification code has expired. Start again." });
    }
    const canonicalId = typeof stateDoc.canonicalId === "string" ? stateDoc.canonicalId.trim() : "";
    if (!canonicalId) return res.status(400).json({ error: "Verification is incomplete" });
    const productionClerkUserId = req.auth.clerkUserId;
    if (isProtectedRecoveryIdentity({ canonicalId, productionClerkUserId })) {
      return res.status(403).json({ error: "This account requires owner-assisted recovery", code: "protected_account" });
    }
    if (await isAdminCanonicalUser(client, canonicalId)) {
      return res.status(403).json({ error: "This account requires owner-assisted recovery", code: "admin_manual_review" });
    }
    if (await hasMeaningfulProductionUserData(client, productionClerkUserId)) {
      return res.status(409).json({ error: "This Production account already has activity. Contact support for manual review.", code: "manual_review_required" });
    }
    const existingLink = await getIdentityLink(client, "production", productionClerkUserId);
    if (existingLink) return res.status(409).json({ error: "This account is already linked" });
    const existingGuard = await client.fetch(`*[_id == $id][0]{_id}`, {
      id: identityGuardDocId(canonicalId),
    });
    if (existingGuard) {
      return res.status(409).json({ error: "This existing account is already linked to another Production account" });
    }
    const importedUser = await findProductionUserByExternalId(productionClient, canonicalId);
    if (!importedUser) {
      return res.status(409).json({ error: "The imported Production account is not ready yet. Try again after migration completes.", code: "target_not_ready" });
    }

    let linkResult;
    try {
      linkResult = await linkProductionIdentity({
        client,
        productionClient,
        productionClerkUserId,
        canonicalId,
        method: "legacy_browser_verification",
        importedUser,
        recoveryStateId: stateDoc._id,
        requestIp: getRequestIp(req),
      });
    } catch (error) {
      console.warn("⚠️ [RECOVERY] Legacy complete conflict:", error?.message || error);
      return res.status(409).json({ error: "Could not link this account. It may already be linked. Contact support if this repeats." });
    }

    clearRecoveryAttempts(`legacy-complete:${productionClerkUserId}`);
    return res.json({
      success: true,
      canonicalUserId: linkResult.canonicalId,
      metadataSynced: linkResult.metadataSynced,
    });
  } catch (error) {
    console.error("❌ [RECOVERY] Legacy complete error:", error?.message || error);
    return res.status(500).json({ error: "Could not complete recovery" });
  }
});

// Authoritative wallet state (Sanity-backed, with one-time legacy metadata fallback)
app.get("/api/wallet", requireAuth, async (req, res) => {
  try {
    const client = sanityWriteClient();
    if (!client) return res.status(503).json({ error: "Sanity is not configured" });

    const { primary } = await ensureSanityUserDoc(client, req.auth.canonicalUserId, req.auth.clerkUser, req.auth.identityStatus, { canonicalDocId: req.auth.canonicalDocId });
    const meta = req.auth.clerkUser?.unsafeMetadata || {};

    const points = typeof primary.points === "number" ? primary.points : Number(meta.points || 0);
    const transactions =
      Array.isArray(primary.transactions) && primary.transactions.length > 0
        ? primary.transactions
        : sanitizeTransactions(meta.transactions);
    const streak = typeof primary.streak === "number" ? primary.streak : Number(meta.streak || 0);
    const lastRewardDate = primary.lastRewardDate || meta.lastRewardDate || null;
    const referralCode = primary.referralCode || meta.referralCode || req.auth.canonicalUserId;
    const referralBy = primary.referralBy || meta.referralBy || null;
    const referrals =
      Array.isArray(primary.referrals) && primary.referrals.length > 0
        ? primary.referrals
        : Array.isArray(meta.referrals)
          ? meta.referrals
          : [];

    res.json({
      canonicalUserId: req.auth.canonicalUserId,
      points,
      transactions,
      streak,
      lastRewardDate,
      referralCode,
      referralBy,
      referrals,
    });
  } catch (error) {
    console.error("❌ [WALLET] Load error:", error);
    res.status(500).json({ error: "Failed to load wallet" });
  }
});

// Server-enforced daily reward claim
app.post("/api/wallet/daily-reward", requireAuth, async (req, res) => {
  try {
    const client = sanityWriteClient();
    if (!client) return res.status(503).json({ error: "Sanity is not configured" });

    const { primary, all } = await ensureSanityUserDoc(client, req.auth.canonicalUserId, req.auth.clerkUser, req.auth.identityStatus, { canonicalDocId: req.auth.canonicalDocId });
    const meta = req.auth.clerkUser?.unsafeMetadata || {};
    const today = new Date().toISOString().split("T")[0];
    const currentLastDate = primary.lastRewardDate || meta.lastRewardDate || null;

    if (currentLastDate === today) {
      return res.status(409).json({ error: "Daily reward already claimed today" });
    }

    const currentStreak = typeof primary.streak === "number" ? primary.streak : Number(meta.streak || 0);
    const newStreak = currentStreak >= 7 ? 1 : currentStreak + 1;
    const rewardPoints = 10 * newStreak;
    const currentPoints = typeof primary.points === "number" ? primary.points : Number(meta.points || 0);
    const newPoints = currentPoints + rewardPoints;
    const existingTx =
      Array.isArray(primary.transactions) && primary.transactions.length > 0
        ? primary.transactions
        : sanitizeTransactions(meta.transactions);

    const tx = {
      _key: `daily_${today}_${crypto.randomUUID().slice(0, 8)}`,
      id: `daily_${Date.now()}`,
      type: "earned",
      points: rewardPoints,
      description: `Dag ${newStreak} belöning 🎁`,
      date: new Date().toISOString(),
    };
    const nextTx = sanitizeTransactions([tx, ...existingTx]);

    await updateSanityWalletDocs(client, all, {
      points: newPoints,
      streak: newStreak,
      lastRewardDate: today,
      transactions: nextTx,
    });

    await syncClerkMetadataBestEffort(
      req.auth.clerkClient,
      req.auth.clerkUserId,
      {
        points: newPoints,
        streak: newStreak,
        lastRewardDate: today,
        transactions: nextTx,
      },
      req.auth.instanceId,
    );

    res.json({
      points: newPoints,
      rewardPoints,
      streak: newStreak,
      lastRewardDate: today,
      transaction: tx,
      transactions: nextTx,
    });
  } catch (error) {
    console.error("❌ [WALLET] Daily reward error:", error);
    res.status(500).json({ error: "Failed to claim daily reward" });
  }
});

// Server-enforced peer-to-peer points transfer (sender derived strictly from JWT)
app.post("/api/wallet/transfer", requireAuth, async (req, res) => {
  try {
    const client = sanityWriteClient();
    if (!client) return res.status(503).json({ error: "Sanity is not configured" });

    const recipientId = typeof req.body?.recipientId === "string" ? req.body.recipientId.trim() : "";
    const amount = Number(req.body?.amount);
    const senderId = req.auth.canonicalUserId;

    if (!recipientId || !Number.isInteger(amount) || amount < 10) {
      return res.status(400).json({ error: "Minimum transfer is 10 points and a valid recipient is required" });
    }
    if (recipientId === senderId || recipientId === req.auth.clerkUserId) {
      return res.status(400).json({ error: "Cannot transfer points to yourself" });
    }

    const acceptedFriend = await client.fetch(
      `*[_type == "friendRequest" && status == "accepted" && ((fromUserId == $sender && toUserId == $recipient) || (fromUserId == $recipient && toUserId == $sender))][0]{ _id }`,
      { sender: senderId, recipient: recipientId },
    );
    const legacyFriends = Array.isArray(req.auth.clerkUser?.unsafeMetadata?.friends)
      ? req.auth.clerkUser.unsafeMetadata.friends
      : [];
    const hasLegacyFriend = legacyFriends.some((f) => f?.clerkId === recipientId);
    if (!acceptedFriend && !hasLegacyFriend) {
      return res.status(403).json({ error: "You can only transfer points to accepted friends" });
    }

    const { primary: senderPrimary, all: senderDocs } = await ensureSanityUserDoc(
      client,
      senderId,
      req.auth.clerkUser,
      req.auth.identityStatus,
      { canonicalDocId: req.auth.canonicalDocId },
    );
    const senderPoints = typeof senderPrimary.points === "number" ? senderPrimary.points : 0;
    if (senderPoints < amount) {
      return res.status(400).json({ error: "Insufficient points balance" });
    }

    const recipientMatch = await resolveClerkUserAcrossInstances(recipientId).catch(() => null);
    const recipientClerkUser = recipientMatch?.user || null;
    const recipientResolution = recipientClerkUser
      ? await resolveCanonicalForClerkUser(
          client,
          recipientMatch.instance.id,
          recipientClerkUser,
          recipientClerkUser.id,
        )
      : null;
    const recipientCanonicalId = recipientResolution?.canonicalUserId || recipientId;
    const { primary: recipientPrimary, all: recipientDocs } = await ensureSanityUserDoc(
      client,
      recipientCanonicalId,
      recipientClerkUser,
      recipientResolution?.identityStatus || "new_user",
      { canonicalDocId: recipientResolution?.canonicalDocId || null },
    );

    const newSenderPoints = senderPoints - amount;
    const recipientCurrentPoints = typeof recipientPrimary.points === "number" ? recipientPrimary.points : 0;
    const newRecipientPoints = recipientCurrentPoints + amount;

    const nowIso = new Date().toISOString();
    const senderTx = {
      _key: `tx_sent_${crypto.randomUUID().slice(0, 8)}`,
      id: `transfer_sent_${Date.now()}`,
      type: "spent",
      points: amount,
      description: `Överfört ${amount} poäng till ${recipientPrimary.name || recipientCanonicalId.slice(-8)}`,
      date: nowIso,
    };
    const recipientTx = {
      _key: `tx_recv_${crypto.randomUUID().slice(0, 8)}`,
      id: `transfer_recv_${Date.now()}`,
      type: "earned",
      points: amount,
      description: `Mottagit ${amount} poäng`,
      date: nowIso,
    };

    const nextSenderTx = sanitizeTransactions([senderTx, ...(senderPrimary.transactions || [])]);
    const nextRecipientTx = sanitizeTransactions([recipientTx, ...(recipientPrimary.transactions || [])]);

    await updateSanityWalletDocs(client, senderDocs, {
      points: newSenderPoints,
      transactions: nextSenderTx,
    });
    await updateSanityWalletDocs(client, recipientDocs, {
      points: newRecipientPoints,
      transactions: nextRecipientTx,
    });

    await syncClerkMetadataBestEffort(
      req.auth.clerkClient,
      req.auth.clerkUserId,
      {
        points: newSenderPoints,
        transactions: nextSenderTx,
      },
      req.auth.instanceId,
    );
    await syncClerkMetadataAcrossInstancesBestEffort(recipientCanonicalId, {
      points: newRecipientPoints,
      transactions: nextRecipientTx,
    });

    res.json({
      success: true,
      senderPoints: newSenderPoints,
      recipientPoints: newRecipientPoints,
      transaction: senderTx,
    });
  } catch (error) {
    console.error("❌ [WALLET] Transfer error:", error);
    res.status(500).json({ error: "Failed to transfer points" });
  }
});

// Server-authoritative booking quotes.
// The original pricing rules below are copied without changes from the
// TaxiOrderService.calculateTaxiPrice baseline (15 km placeholder distance).
const BOOKING_QUOTE_TTL_MS = 15 * 60 * 1000;

function getBookingQuoteSecret() {
  return (
    process.env.BOOKING_QUOTE_SECRET ||
    process.env.CLERK_SECRET_KEY ||
    process.env.CLERK_PROD_SECRET_KEY ||
    process.env.CLERK_DEV_SECRET_KEY ||
    process.env.SANITY_API_TOKEN ||
    "local-booking-quote-secret"
  );
}

function calculateTaxiQuoteAmount({
  scheduledDateTime,
  timezoneOffsetMinutes = 0,
  isRoundTrip = false,
  passengers = 1,
}) {
  const distance = 15;
  const BASE_FARE = 45;
  const PRICE_PER_KM = 12;
  const PRICE_PER_MINUTE = 8;
  const MINIMUM_FARE = 85;
  const PASSENGER_SURCHARGE = 15;
  const estimatedMinutes = Math.max(5, (distance / 30) * 60);

  let totalPrice = BASE_FARE;
  if (distance > 0) totalPrice += distance * PRICE_PER_KM;
  if (estimatedMinutes > 10) {
    totalPrice += (estimatedMinutes - 10) * PRICE_PER_MINUTE;
  }
  if (passengers > 1) {
    totalPrice += (passengers - 1) * PASSENGER_SURCHARGE;
  }
  totalPrice = Math.max(totalPrice, MINIMUM_FARE);

  if (scheduledDateTime) {
    const timestamp = Date.parse(scheduledDateTime);
    const offset = Number.isFinite(Number(timezoneOffsetMinutes))
      ? Number(timezoneOffsetMinutes)
      : 0;
    // Shift to the booking's local wall-clock time, then read UTC parts so
    // the server timezone cannot change the surcharge decision.
    const bookingTime = new Date(timestamp - offset * 60000);
    const hour = bookingTime.getUTCHours();
    if (hour >= 22 || hour < 6) {
      totalPrice *= 1.3;
    } else if ((hour >= 7 && hour <= 9) || (hour >= 16 && hour <= 18)) {
      const dayOfWeek = bookingTime.getUTCDay();
      if (dayOfWeek >= 1 && dayOfWeek <= 5) {
        totalPrice *= 1.15;
      }
    }
  }

  if (isRoundTrip) {
    totalPrice = totalPrice * 1.8;
  }
  totalPrice *= 1.05;
  totalPrice *= 1.25;
  return Math.round(totalPrice);
}

function normalizeTaxiBookingParams(input) {
  const scheduledDateTime = input?.scheduledDateTime;
  const timestamp = Date.parse(scheduledDateTime);
  if (!scheduledDateTime || !Number.isFinite(timestamp)) {
    return { error: "scheduledDateTime must be a valid date" };
  }
  const passengers = Number(input?.passengers ?? 1);
  if (!Number.isInteger(passengers) || passengers < 1 || passengers > 4) {
    return { error: "passengers must be between 1 and 4" };
  }
  const timezoneOffsetMinutes = Number(input?.timezoneOffsetMinutes ?? 0);
  if (!Number.isFinite(timezoneOffsetMinutes) || Math.abs(timezoneOffsetMinutes) > 14 * 60) {
    return { error: "timezoneOffsetMinutes is invalid" };
  }
  return {
    params: {
      service: "taxi",
      scheduledDateTime: new Date(timestamp).toISOString(),
      timezoneOffsetMinutes,
      isRoundTrip: input?.isRoundTrip === true,
      passengers,
    },
  };
}

function hashTaxiBookingParams(params) {
  const canonical = JSON.stringify([
    params.service,
    params.scheduledDateTime,
    params.timezoneOffsetMinutes,
    params.isRoundTrip,
    params.passengers,
  ]);
  return crypto.createHash("sha256").update(canonical).digest("base64url");
}

function signBookingQuote(payload) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = crypto
    .createHmac("sha256", getBookingQuoteSecret())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${signature}`;
}

function verifyBookingQuoteToken(token) {
  if (typeof token !== "string" || !token.includes(".")) {
    return { ok: false, code: "QUOTE_INVALID", error: "Invalid booking quote" };
  }
  const [encoded, signature] = token.split(".");
  const expected = crypto
    .createHmac("sha256", getBookingQuoteSecret())
    .update(encoded)
    .digest("base64url");
  const signatureBuffer = Buffer.from(signature || "", "utf8");
  const expectedBuffer = Buffer.from(expected, "utf8");
  if (
    signatureBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)
  ) {
    return { ok: false, code: "QUOTE_INVALID", error: "Invalid booking quote" };
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (
      !payload ||
      payload.v !== 2 ||
      payload.s !== "taxi" ||
      typeof payload.u !== "string" ||
      !payload.u.trim() ||
      typeof payload.b !== "string" ||
      !payload.b
    ) {
      return { ok: false, code: "QUOTE_INVALID", error: "Invalid booking quote" };
    }
    if (!Number.isFinite(payload.exp) || payload.exp < Date.now()) {
      return { ok: false, code: "QUOTE_EXPIRED", error: "Booking quote has expired" };
    }
    if (!Number.isFinite(payload.a) || payload.a <= 0 || !Number.isFinite(payload.p) || payload.p <= 0) {
      return { ok: false, code: "QUOTE_INVALID", error: "Invalid booking quote" };
    }
    return { ok: true, payload };
  } catch {
    return { ok: false, code: "QUOTE_INVALID", error: "Invalid booking quote" };
  }
}

app.post("/api/booking/quote", requireAuth, (req, res) => {
  try {
    if (req.body?.service !== "taxi") {
      return res.status(400).json({ error: "Unsupported booking service" });
    }
    const normalized = normalizeTaxiBookingParams(req.body);
    if (normalized.error) {
      return res.status(400).json({ error: normalized.error });
    }
    const bookingParams = normalized.params;
    const amountSek = calculateTaxiQuoteAmount(bookingParams);
    const pointsRequired = Math.round(amountSek * 10);
    const bookingParamsHash = hashTaxiBookingParams(bookingParams);
    const expiresAt = Date.now() + BOOKING_QUOTE_TTL_MS;
    const payload = {
      v: 2,
      s: "taxi",
      u: req.auth.canonicalUserId,
      a: amountSek,
      p: pointsRequired,
      b: bookingParamsHash,
      exp: expiresAt,
    };
    return res.json({
      quoteId: signBookingQuote(payload),
      service: "taxi",
      amountSek,
      pointsRequired,
      bookingParamsHash,
      currency: "SEK",
      expiresAt: new Date(expiresAt).toISOString(),
    });
  } catch (error) {
    console.error("❌ [BOOKING] Quote error:", error);
    return res.status(500).json({ error: "Could not calculate booking quote" });
  }
});

// Server-enforced spend / refund for service bookings.
// Points are validated against the booking amount, debited atomically, and
// guarded by idempotency keys so retries cannot double-charge the wallet.
app.post("/api/wallet/spend", requireAuth, async (req, res) => {
  try {
    const client = sanityWriteClient();
    if (!client) return res.status(503).json({ error: "Sanity is not configured" });

    const pointsToUse = Number(req.body?.pointsToUse);
    const description =
      typeof req.body?.description === "string" && req.body.description.trim()
        ? req.body.description.trim().slice(0, 140)
        : "Booking points redemption";
    const mode = req.body?.mode === "partial" ? "partial" : "full";
    const keyResult = normalizeWalletIdempotencyKey(req.body?.idempotencyKey);

    if (keyResult.error) return res.status(400).json({ error: keyResult.error });
    if (!Number.isInteger(pointsToUse) || pointsToUse <= 0) {
      return res.status(400).json({ error: "pointsToUse must be a positive integer" });
    }

    let authorizedQuote = null;
    if (req.body?.quoteId !== undefined && req.body?.quoteId !== null && req.body?.quoteId !== "") {
      const verified = verifyBookingQuoteToken(req.body.quoteId);
      if (!verified.ok) {
        return res.status(409).json({ error: verified.error, code: verified.code });
      }
      authorizedQuote = verified.payload;
      if (authorizedQuote.u !== req.auth.canonicalUserId) {
        return res.status(409).json({
          error: "Booking quote belongs to a different account",
          code: "QUOTE_MISMATCH",
        });
      }
      if (req.body?.service !== authorizedQuote.s) {
        return res.status(409).json({
          error: "Booking quote does not match the requested service",
          code: "QUOTE_MISMATCH",
        });
      }
      const normalizedBooking = normalizeTaxiBookingParams(req.body?.bookingParams);
      if (normalizedBooking.error) {
        return res.status(400).json({
          error: "bookingParams is invalid",
          code: "QUOTE_MISMATCH",
        });
      }
      const bookingHash = hashTaxiBookingParams(normalizedBooking.params);
      const expectedAmount = calculateTaxiQuoteAmount(normalizedBooking.params);
      const expectedQuotePoints = Math.round(expectedAmount * 10);
      if (
        bookingHash !== authorizedQuote.b ||
        expectedAmount !== authorizedQuote.a ||
        expectedQuotePoints !== authorizedQuote.p
      ) {
        return res.status(409).json({
          error: "Booking quote does not match the booking details",
          code: "QUOTE_MISMATCH",
          expectedAmountSek: authorizedQuote.a,
          expectedPoints: authorizedQuote.p,
        });
      }
    }

    if (req.body?.amountSek !== undefined && req.body?.amountSek !== null) {
      const amountSek = Number(req.body.amountSek);
      if (!Number.isFinite(amountSek) || amountSek <= 0) {
        return res.status(400).json({ error: "amountSek must be a positive number" });
      }
      if (authorizedQuote && Number(amountSek) !== authorizedQuote.a) {
        return res.status(409).json({
          error: "The booking price changed. Confirm the new total before paying.",
          code: "QUOTE_MISMATCH",
          expectedAmountSek: authorizedQuote.a,
          expectedPoints: authorizedQuote.p,
        });
      }
      if (mode === "full") {
        const expectedPoints = Math.round(amountSek * 10);
        if (pointsToUse !== expectedPoints || (authorizedQuote && pointsToUse !== authorizedQuote.p)) {
          return res.status(409).json({
            error: authorizedQuote
              ? "The booking points changed. Confirm the new total before paying."
              : `Points amount must equal ${expectedPoints} points for ${amountSek} SEK`,
            code: authorizedQuote ? "QUOTE_MISMATCH" : "POINTS_AMOUNT_MISMATCH",
            expectedPoints: authorizedQuote ? authorizedQuote.p : expectedPoints,
            expectedAmountSek: authorizedQuote ? authorizedQuote.a : amountSek,
          });
        }
      } else {
        const maxPoints = Math.round(Math.min(amountSek * 0.5, 100) * 10);
        if (pointsToUse > maxPoints) {
          return res.status(400).json({
            error: `Combined payment cannot use more than ${maxPoints} points`,
            code: "POINTS_AMOUNT_MISMATCH",
            expectedPoints: maxPoints,
          });
        }
      }
    } else if (authorizedQuote) {
      return res.status(400).json({ error: "amountSek is required with a booking quote" });
    }

    const idempotencyKey = keyResult.key;
    for (let attempt = 0; attempt < 5; attempt++) {
      const { primary, all } = await ensureSanityUserDoc(client, req.auth.canonicalUserId, req.auth.clerkUser, req.auth.identityStatus, { canonicalDocId: req.auth.canonicalDocId });
      const currentPoints = typeof primary.points === "number" && Number.isFinite(primary.points)
        ? primary.points
        : 0;

      if (idempotencyKey) {
        const existingTx = findWalletTransaction(primary.transactions, idempotencyKey);
        if (existingTx) {
          if (existingTx.type !== "spent" || Number(existingTx.points) !== pointsToUse) {
            return res.status(409).json({
              error: "Idempotency key was already used for a different payment",
              code: "IDEMPOTENCY_CONFLICT",
            });
          }
          return res.json({
            success: true,
            alreadyProcessed: true,
            points: currentPoints,
            transaction: existingTx,
          });
        }
      }

      if (currentPoints < pointsToUse) {
        return res.status(400).json({
          error: "Insufficient points balance",
          code: "INSUFFICIENT_POINTS",
          points: currentPoints,
          requiredPoints: pointsToUse,
        });
      }

      const nextPoints = currentPoints - pointsToUse;
      if (nextPoints < 0) {
        return res.status(400).json({
          error: "Insufficient points balance",
          code: "INSUFFICIENT_POINTS",
          points: currentPoints,
          requiredPoints: pointsToUse,
        });
      }

      const tx = {
        _key: `spend_${crypto.randomUUID().slice(0, 8)}`,
        id: idempotencyKey || `spend_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
        type: "spent",
        points: pointsToUse,
        description,
        date: new Date().toISOString(),
      };
      const nextTx = sanitizeTransactions([tx, ...(primary.transactions || [])]);

      try {
        await patchWalletPrimaryDoc(client, primary, { points: nextPoints, transactions: nextTx });
      } catch (error) {
        if (isSanityWriteConflict(error) && attempt < 4) {
          await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
          continue;
        }
        throw error;
      }

      const secondaryDocs = all.filter((doc) => doc._id !== primary._id);
      if (secondaryDocs.length > 0) {
        await updateSanityWalletDocs(client, secondaryDocs, { points: nextPoints, transactions: nextTx }).catch((error) => {
          console.warn("⚠️ [WALLET] Secondary spend sync skipped:", error?.message || error);
        });
      }
      await syncClerkMetadataBestEffort(
        req.auth.clerkClient,
        req.auth.clerkUserId,
        {
          points: nextPoints,
          transactions: nextTx,
        },
        req.auth.instanceId,
      );

      return res.json({ success: true, alreadyProcessed: false, points: nextPoints, transaction: tx });
    }

    return res.status(409).json({ error: "Wallet changed concurrently. Please try again." });
  } catch (error) {
    console.error("❌ [WALLET] Spend error:", error);
    res.status(500).json({ error: "Failed to spend points" });
  }
});

app.post("/api/wallet/refund", requireAuth, async (req, res) => {
  try {
    const client = sanityWriteClient();
    if (!client) return res.status(503).json({ error: "Sanity is not configured" });

    const pointsToRefund = Number(req.body?.pointsToRefund);
    const description =
      typeof req.body?.description === "string" && req.body.description.trim()
        ? req.body.description.trim().slice(0, 140)
        : "Booking points refund";
    const keyResult = normalizeWalletIdempotencyKey(req.body?.idempotencyKey);
    const originalTransactionId =
      typeof req.body?.originalTransactionId === "string"
        ? req.body.originalTransactionId.trim().slice(0, 140)
        : "";

    if (keyResult.error) return res.status(400).json({ error: keyResult.error });
    if (!Number.isInteger(pointsToRefund) || pointsToRefund <= 0 || pointsToRefund > 100000) {
      return res.status(400).json({ error: "Invalid refund amount" });
    }
    // Refunds are a privileged point-credit operation. A non-admin must tie
    // the refund to a real spent transaction in their own wallet, so callers
    // cannot mint points by omitting the original transaction.
    if (!originalTransactionId && req.auth.isAdmin !== true) {
      return res.status(403).json({
        error: "Refunds require the original points transaction",
        code: "ORIGINAL_TRANSACTION_REQUIRED",
      });
    }

    const idempotencyKey = keyResult.key;
    for (let attempt = 0; attempt < 5; attempt++) {
      const { primary, all } = await ensureSanityUserDoc(client, req.auth.canonicalUserId, req.auth.clerkUser, req.auth.identityStatus, { canonicalDocId: req.auth.canonicalDocId });
      const currentPoints = typeof primary.points === "number" && Number.isFinite(primary.points)
        ? primary.points
        : 0;

      if (idempotencyKey) {
        const existingTx = findWalletTransaction(primary.transactions, idempotencyKey);
        if (existingTx) {
          if (
            existingTx.type !== "earned" ||
            Number(existingTx.points) !== pointsToRefund ||
            (originalTransactionId && existingTx.refundOf !== originalTransactionId)
          ) {
            return res.status(409).json({
              error: "Idempotency key was already used for a different refund",
              code: "IDEMPOTENCY_CONFLICT",
            });
          }
          return res.json({
            success: true,
            alreadyProcessed: true,
            points: currentPoints,
            transaction: existingTx,
          });
        }
      }

      if (originalTransactionId) {
        const originalTx = findWalletTransaction(primary.transactions, originalTransactionId);
        if (!originalTx || originalTx.type !== "spent") {
          return res.status(400).json({
            error: "Original points transaction was not found",
            code: "ORIGINAL_TRANSACTION_NOT_FOUND",
          });
        }
        const originalPoints = Number(originalTx.points) || 0;
        const alreadyRefunded = (Array.isArray(primary.transactions) ? primary.transactions : [])
          .filter((tx) => tx && tx.type === "earned" && tx.refundOf === originalTransactionId)
          .reduce((sum, tx) => sum + (Number(tx.points) || 0), 0);
        if (alreadyRefunded > 0) {
          return res.status(409).json({
            error: "This points payment was already refunded",
            code: "ALREADY_REFUNDED",
            points: currentPoints,
          });
        }
        if (pointsToRefund > originalPoints) {
          return res.status(400).json({
            error: "Refund amount exceeds the original points payment",
            code: "REFUND_EXCEEDS_ORIGINAL",
            points: currentPoints,
          });
        }
      }

      const nextPoints = currentPoints + pointsToRefund;
      const tx = {
        _key: `refund_${crypto.randomUUID().slice(0, 8)}`,
        id: idempotencyKey || `refund_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`,
        type: "earned",
        points: pointsToRefund,
        description,
        date: new Date().toISOString(),
        ...(originalTransactionId ? { refundOf: originalTransactionId } : {}),
      };
      const nextTx = sanitizeTransactions([tx, ...(primary.transactions || [])]);

      try {
        await patchWalletPrimaryDoc(client, primary, { points: nextPoints, transactions: nextTx });
      } catch (error) {
        if (isSanityWriteConflict(error) && attempt < 4) {
          await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
          continue;
        }
        throw error;
      }

      const secondaryDocs = all.filter((doc) => doc._id !== primary._id);
      if (secondaryDocs.length > 0) {
        await updateSanityWalletDocs(client, secondaryDocs, { points: nextPoints, transactions: nextTx }).catch((error) => {
          console.warn("⚠️ [WALLET] Secondary refund sync skipped:", error?.message || error);
        });
      }
      await syncClerkMetadataBestEffort(
        req.auth.clerkClient,
        req.auth.clerkUserId,
        {
          points: nextPoints,
          transactions: nextTx,
        },
        req.auth.instanceId,
      );

      return res.json({ success: true, alreadyProcessed: false, points: nextPoints, transaction: tx });
    }

    return res.status(409).json({ error: "Wallet changed concurrently. Please try again." });
  } catch (error) {
    console.error("❌ [WALLET] Refund error:", error);
    res.status(500).json({ error: "Failed to refund points" });
  }
});

// Verify Stripe Checkout Session or PaymentIntent before crediting wallet points
app.post("/api/wallet/confirm-stripe-purchase", requireAuth, async (req, res) => {
  try {
    if (!ONLINE_PAYMENTS_ENABLED) return sendOnlinePaymentsUnavailable(res);
    if (!stripe) return res.status(503).json({ error: "Stripe is not configured" });
    const client = sanityWriteClient();
    if (!client) return res.status(503).json({ error: "Sanity is not configured" });

    const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
    const paymentIntentId = typeof req.body?.paymentIntentId === "string" ? req.body.paymentIntentId.trim() : "";
    if (!sessionId && !paymentIntentId) {
      return res.status(400).json({ error: "sessionId or paymentIntentId is required" });
    }

    let txKey;
    let creditedPoints = 0;
    let amountPaidSek = 0;
    let metadata = {};

    if (sessionId) {
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.payment_status !== "paid") {
        return res.status(400).json({ error: "Stripe Checkout session is not paid" });
      }
      metadata = session.metadata || {};
      txKey = `stripe_cs_${session.id}`;
      amountPaidSek = (session.amount_total || 0) / 100;
      creditedPoints = Number(metadata.points) || Math.round(amountPaidSek * 10);
    } else {
      const pi = await stripe.paymentIntents.retrieve(paymentIntentId);
      if (pi.status !== "succeeded") {
        return res.status(400).json({ error: "Stripe PaymentIntent has not succeeded" });
      }
      metadata = pi.metadata || {};
      txKey = `stripe_pi_${pi.id}`;
      amountPaidSek = (pi.amount_received || pi.amount || 0) / 100;
      creditedPoints = Number(metadata.points) || Math.round(amountPaidSek * 10);
    }

    if (
      metadata.canonicalUserId &&
      metadata.canonicalUserId !== req.auth.canonicalUserId &&
      metadata.clerkUserId !== req.auth.clerkUserId
    ) {
      return res.status(403).json({ error: "Payment does not belong to the authenticated user" });
    }

    const { primary, all } = await ensureSanityUserDoc(client, req.auth.canonicalUserId, req.auth.clerkUser, req.auth.identityStatus, { canonicalDocId: req.auth.canonicalDocId });
    const existingTx = Array.isArray(primary.transactions) ? primary.transactions : [];
    if (existingTx.some((t) => t?.id === txKey)) {
      return res.json({
        success: true,
        alreadyCredited: true,
        points: primary.points || 0,
        creditedPoints: 0,
        transactions: existingTx,
      });
    }

    const currentPoints = typeof primary.points === "number" ? primary.points : 0;
    const nextPoints = currentPoints + creditedPoints;
    const tx = {
      _key: txKey.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64),
      id: txKey,
      type: "earned",
      points: creditedPoints,
      description: `Köp av ${creditedPoints} poäng för ${amountPaidSek.toFixed(2)} SEK 💳`,
      date: new Date().toISOString(),
    };
    const nextTx = sanitizeTransactions([tx, ...existingTx]);

    await updateSanityWalletDocs(client, all, { points: nextPoints, transactions: nextTx });
    await syncClerkMetadataBestEffort(
      req.auth.clerkClient,
      req.auth.clerkUserId,
      {
        points: nextPoints,
        transactions: nextTx,
      },
      req.auth.instanceId,
    );

    res.json({
      success: true,
      points: nextPoints,
      creditedPoints,
      transactions: nextTx,
    });
  } catch (error) {
    console.error("❌ [WALLET] Stripe purchase confirmation error:", error);
    res.status(500).json({ error: "Failed to verify Stripe purchase" });
  }
});

// Server-enforced referral code redemption
app.post("/api/referrals/apply", requireAuth, async (req, res) => {
  try {
    const client = sanityWriteClient();
    if (!client) return res.status(503).json({ error: "Sanity is not configured" });

    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    if (!code) {
      return res.status(400).json({ error: "Referral code is required" });
    }

    const currentCanonicalId = req.auth.canonicalUserId;
    const { primary: currentDoc, all: currentDocs } = await ensureSanityUserDoc(
      client,
      currentCanonicalId,
      req.auth.clerkUser,
      req.auth.identityStatus,
      { canonicalDocId: req.auth.canonicalDocId },
    );

    if (currentDoc.referralBy || req.auth.clerkUser?.unsafeMetadata?.referralBy) {
      return res.status(409).json({ error: "Referral code already applied" });
    }

    const referrerUser = await client.fetch(
      `*[_type == "users" && (referralCode == $code || clerkId == $code || clerkProdId == $code)][0]`,
      { code },
    );
    if (!referrerUser) {
      return res.status(404).json({ error: "Invalid referral code" });
    }
    if (
      referrerUser.clerkId === currentCanonicalId ||
      referrerUser.clerkProdId === req.auth.clerkUserId
    ) {
      return res.status(400).json({ error: "Cannot use your own referral code" });
    }

    const referrerReferrals = Array.isArray(referrerUser.referrals) ? referrerUser.referrals : [];
    const currentReferrals = Array.isArray(currentDoc.referrals) ? currentDoc.referrals : [];
    if (referrerReferrals.length >= 10) {
      return res.status(400).json({ error: "Referrer has reached the 10-referral limit" });
    }
    if (currentReferrals.length >= 10 || currentReferrals.some((r) => r?.clerkId === referrerUser.clerkId)) {
      return res.status(400).json({ error: "Referral limit reached or already linked" });
    }

    const referralBonus = 50;
    const nowIso = new Date().toISOString();
    const currentNewPoints = (typeof currentDoc.points === "number" ? currentDoc.points : 0) + referralBonus;
    const referrerNewPoints = (typeof referrerUser.points === "number" ? referrerUser.points : 0) + referralBonus;

    const referrerName =
      referrerUser.name || referrerUser.userName || `User ${String(referrerUser.clerkId || "").slice(-8)}`;
    const currentName =
      currentDoc.name ||
      currentDoc.userName ||
      [req.auth.clerkUser?.firstName, req.auth.clerkUser?.lastName].filter(Boolean).join(" ").trim() ||
      `User ${currentCanonicalId.slice(-8)}`;

    const userReferralRecord = {
      _key: `ref_${crypto.randomUUID().slice(0, 8)}`,
      id: `referral_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      clerkId: referrerUser.clerkId,
      name: referrerName,
      joinedAt: nowIso,
      status: "active",
      pointsEarned: referralBonus,
    };
    const referrerReferralRecord = {
      _key: `ref_${crypto.randomUUID().slice(0, 8)}`,
      id: `referral_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      clerkId: currentCanonicalId,
      name: currentName,
      joinedAt: nowIso,
      status: "completed",
      pointsEarned: referralBonus,
    };

    const userTx = {
      _key: `ref_tx_${crypto.randomUUID().slice(0, 8)}`,
      id: `referral_bonus_${Date.now()}`,
      type: "earned",
      points: referralBonus,
      description: `Referral bonus från ${referrerName}`,
      date: nowIso,
    };
    const referrerTx = {
      _key: `ref_tx_${crypto.randomUUID().slice(0, 8)}`,
      id: `referral_bonus_${Date.now()}_r`,
      type: "earned",
      points: referralBonus,
      description: `Referral bonus från ${currentName}`,
      date: nowIso,
    };

    const nextUserReferrals = [...currentReferrals, userReferralRecord].slice(0, 100);
    const nextReferrerReferrals = [...referrerReferrals, referrerReferralRecord].slice(0, 100);
    const nextUserTx = sanitizeTransactions([userTx, ...(currentDoc.transactions || [])]);
    const nextReferrerTx = sanitizeTransactions([referrerTx, ...(referrerUser.transactions || [])]);

    await updateSanityWalletDocs(client, currentDocs, {
      points: currentNewPoints,
      referralBy: code,
      referrals: nextUserReferrals,
      transactions: nextUserTx,
    });
    await client
      .patch(referrerUser._id)
      .set({
        points: referrerNewPoints,
        referrals: nextReferrerReferrals,
        transactions: nextReferrerTx,
      })
      .commit();

    await syncClerkMetadataBestEffort(
      req.auth.clerkClient,
      req.auth.clerkUserId,
      {
        points: currentNewPoints,
        referralBy: code,
        referrals: nextUserReferrals,
        transactions: nextUserTx,
      },
      req.auth.instanceId,
    );
    await syncClerkMetadataAcrossInstancesBestEffort(
      referrerUser.clerkId || referrerUser.clerkProdId,
      {
        points: referrerNewPoints,
        referrals: nextReferrerReferrals,
        transactions: nextReferrerTx,
      },
    );

    res.json({
      success: true,
      points: currentNewPoints,
      referralBonus,
      referrerName,
      referrerClerkId: referrerUser.clerkId,
      referral: userReferralRecord,
      transactions: nextUserTx,
    });
  } catch (error) {
    console.error("❌ [REFERRAL] Apply error:", error);
    res.status(500).json({ error: "Failed to apply referral code" });
  }
});

// Clerk Webhook endpoint (Svix HMAC-SHA256 verified)
function verifySvixWebhook(req, secret) {
  const svixId = req.headers["svix-id"];
  const svixTimestamp = req.headers["svix-timestamp"];
  const svixSignature = req.headers["svix-signature"];
  if (!svixId || !svixTimestamp || !svixSignature || !req.rawBody) return false;

  const tsNum = Number(svixTimestamp);
  if (!Number.isFinite(tsNum) || Math.abs(Math.floor(Date.now() / 1000) - tsNum) > 300) {
    return false;
  }

  const secretBytes = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signedContent = `${svixId}.${svixTimestamp}.${req.rawBody.toString("utf8")}`;
  const expectedSig = crypto
    .createHmac("sha256", secretBytes)
    .update(signedContent)
    .digest("base64");

  const signatures = String(svixSignature)
    .split(" ")
    .map((part) => part.split(",")[1])
    .filter(Boolean);

  return signatures.some((sig) => {
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

async function handleClerkWebhook(req, res, instanceId, signingSecret) {
  try {
    if (!signingSecret) {
      return res.status(503).json({ error: `Clerk webhook secret is not configured for ${instanceId}` });
    }
    if (!verifySvixWebhook(req, signingSecret)) {
      return res.status(401).json({ error: "Invalid webhook signature" });
    }

    const eventType = req.body?.type;
    const data = req.body?.data || {};
    const client = sanityWriteClient();
    if (!client) return res.status(503).json({ error: "Sanity is not configured" });

    if (eventType === "user.created" || eventType === "user.updated") {
      const prodId = data.id;
      const link = await getIdentityLink(client, instanceId, prodId).catch(() => null);
      const externalId =
        typeof data.external_id === "string" && data.external_id.trim() ? data.external_id.trim() : "";
      const canonicalId = link?.canonicalId || externalId || prodId;
      const email =
        data.email_addresses?.find((e) => e.id === data.primary_email_address_id)?.email_address ||
        data.email_addresses?.[0]?.email_address ||
        "";
      const fullName = [data.first_name, data.last_name].filter(Boolean).join(" ").trim();
      const existing = await getSanityUserDocs(client, canonicalId, {
        canonicalDocId: link?.canonicalDocId || null,
      });
      if (existing.length > 0) {
        const patch = {};
        if (!link && prodId && prodId !== canonicalId) patch.clerkProdId = prodId;
        if (email && !existing[0].email) patch.email = email;
        if (fullName && !existing[0].name) {
          patch.name = fullName;
          patch.userName = fullName;
        }
        if (Object.keys(patch).length > 0) {
          await client.patch(existing[0]._id).set(patch).commit();
        }
      }
      // Never create a profile from a webhook. Profile creation is idempotent
      // and identity-checked in POST /api/users/ensure, so a webhook race can
      // no longer create a duplicate document.
    }
    // Note: on user.deleted we intentionally preserve historical orders/records.
    res.json({ received: true, type: eventType, instance: instanceId });
  } catch (error) {
    console.error("❌ [WEBHOOK] Clerk webhook error:", error?.message || error);
    res.status(500).json({ error: "Webhook processing failed" });
  }
}

app.post("/api/webhooks/clerk/development", async (req, res) => {
  const secret =
    process.env.CLERK_DEV_WEBHOOK_SIGNING_SECRET || process.env.CLERK_WEBHOOK_SIGNING_SECRET_DEVELOPMENT || "";
  return handleClerkWebhook(req, res, "development", secret);
});

app.post("/api/webhooks/clerk/production", async (req, res) => {
  const secret =
    process.env.CLERK_PROD_WEBHOOK_SIGNING_SECRET || process.env.CLERK_WEBHOOK_SIGNING_SECRET_PRODUCTION || "";
  return handleClerkWebhook(req, res, "production", secret);
});

// Legacy single-instance webhook path retained for backward compatibility.
app.post("/api/webhooks/clerk", async (req, res) => {
  const instanceId = process.env.CLERK_WEBHOOK_INSTANCE === "development" ? "development" : "production";
  const secret = process.env.CLERK_WEBHOOK_SIGNING_SECRET || "";
  return handleClerkWebhook(req, res, instanceId, secret);
});

async function resolveVerifiedPointsTarget(client, targetId, reqAuth) {
  const rawTarget = typeof targetId === "string" ? targetId.trim() : "";
  if (!rawTarget) return { error: { status: 400, message: "Invalid target user" } };

  const docById = await client
    .fetch(
      `*[_type == "users" && _id == $id][0]{_id, clerkId, clerkProdId, recoveryPlaceholder}`,
      { id: rawTarget },
    )
    .catch(() => null);
  if (docById?.recoveryPlaceholder === true) {
    return { error: { status: 409, message: "Recovery placeholder profiles cannot be modified" } };
  }

  const isSelf = rawTarget === reqAuth.canonicalUserId || rawTarget === reqAuth.clerkUserId;
  if (!docById && isSelf) {
    return {
      canonicalUserId: reqAuth.canonicalUserId,
      clerkUser: reqAuth.clerkUser,
      resolution: {
        canonicalUserId: reqAuth.canonicalUserId,
        canonicalDocId: reqAuth.canonicalDocId,
        identityStatus: reqAuth.identityStatus,
      },
    };
  }

  const lookupId = docById
    ? String(docById.clerkProdId || "").trim() || String(docById.clerkId || "").trim()
    : rawTarget;
  if (!lookupId) {
    return { error: { status: 409, message: "Target identity could not be verified" } };
  }

  const match = await resolveClerkUserAcrossInstances(lookupId).catch(() => null);
  const clerkUser = match?.user || null;
  if (!clerkUser) {
    if (docById) {
      return { error: { status: 409, message: "Target identity could not be verified" } };
    }
    return { error: { status: 404, message: "Target user not found" } };
  }

  const resolution = await resolveCanonicalForClerkUser(
    client,
    match.instance.id,
    clerkUser,
    clerkUser.id,
  );
  return {
    canonicalUserId: resolution?.canonicalUserId || clerkUser.id,
    clerkUser,
    resolution,
  };
}

// Authenticated points endpoint (legacy path preserved, secured with Clerk JWT)
app.post("/api/update-user-points", requireAuth, async (req, res) => {
  try {
    const { userId, pointsToAdd, description, senderId } = req.body;

    if (!userId || typeof pointsToAdd !== "number" || !Number.isFinite(pointsToAdd)) {
      return res.status(400).json({ error: "Invalid request data" });
    }

    const callerCanonical = req.auth.canonicalUserId;
    if (!req.auth.isAdmin) {
      const targetIsSelf = userId === callerCanonical || userId === req.auth.clerkUserId;
      // Ordinary users may only deduct their own points. Any other target,
      // and any positive credit, requires the server-verified admin role.
      if (!targetIsSelf) {
        return res.status(403).json({ error: "Administrator access required to adjust another user's points" });
      }
      if (senderId && senderId !== callerCanonical && senderId !== req.auth.clerkUserId) {
        return res.status(403).json({ error: "Cannot deduct points on behalf of another user" });
      }
      if (pointsToAdd > 0) {
        return res.status(403).json({ error: "Administrator access required to add points" });
      }
    }

    const client = sanityWriteClient();
    if (getConfiguredAuthInstances().length === 0 || !client) {
      return res.status(503).json({ error: "Server auth/database is not configured" });
    }

    const recipientTarget = await resolveVerifiedPointsTarget(client, userId, req.auth);
    if (recipientTarget.error) {
      return res.status(recipientTarget.error.status).json({ error: recipientTarget.error.message });
    }
    const recipientClerk = recipientTarget.clerkUser;
    const recipientResolution = recipientTarget.resolution;
    const recipientCanonical = recipientTarget.canonicalUserId;
    const { primary: recipientPrimary, all: recipientDocs } = await ensureSanityUserDoc(
      client,
      recipientCanonical,
      recipientClerk,
      recipientResolution?.identityStatus || "new_user",
      { canonicalDocId: recipientResolution?.canonicalDocId || null },
    );

    const recipientCurrentPoints = typeof recipientPrimary.points === "number" ? recipientPrimary.points : 0;
    const recipientNewPoints = Math.max(0, recipientCurrentPoints + pointsToAdd);
    const recipientTx = {
      _key: `pts_${crypto.randomUUID().slice(0, 8)}`,
      id: `received_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      type: pointsToAdd >= 0 ? "earned" : "spent",
      points: Math.abs(pointsToAdd),
      description: description || "Points update",
      date: new Date().toISOString(),
    };
    const nextRecipientTx = sanitizeTransactions([recipientTx, ...(recipientPrimary.transactions || [])]);

    await updateSanityWalletDocs(client, recipientDocs, {
      points: recipientNewPoints,
      transactions: nextRecipientTx,
    });
    await syncClerkMetadataAcrossInstancesBestEffort(recipientCanonical, {
      points: recipientNewPoints,
      transactions: nextRecipientTx,
    });

    if (senderId && pointsToAdd > 0) {
      const senderTarget = await resolveVerifiedPointsTarget(client, senderId, req.auth);
      if (senderTarget.error) {
        return res.status(senderTarget.error.status).json({ error: senderTarget.error.message });
      }
      const senderClerk = senderTarget.clerkUser;
      const senderResolution = senderTarget.resolution;
      const senderCanonical = senderTarget.canonicalUserId;
      const { primary: senderPrimary, all: senderDocs } = await ensureSanityUserDoc(
        client,
        senderCanonical,
        senderClerk,
        senderResolution?.identityStatus || "new_user",
        { canonicalDocId: senderResolution?.canonicalDocId || null },
      );
      const senderCurrentPoints = typeof senderPrimary.points === "number" ? senderPrimary.points : 0;
      if (senderCurrentPoints < pointsToAdd) {
        return res.status(400).json({ error: "Insufficient sender points" });
      }
      const senderNewPoints = senderCurrentPoints - pointsToAdd;
      const senderTx = {
        _key: `tx_sent_${crypto.randomUUID().slice(0, 8)}`,
        id: `transfer_sent_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        type: "spent",
        points: pointsToAdd,
        description: `Överfört ${pointsToAdd} poäng till mottagare`,
        date: new Date().toISOString(),
      };
      const nextSenderTx = sanitizeTransactions([senderTx, ...(senderPrimary.transactions || [])]);
      await updateSanityWalletDocs(client, senderDocs, {
        points: senderNewPoints,
        transactions: nextSenderTx,
      });
      await syncClerkMetadataAcrossInstancesBestEffort(senderCanonical, {
        points: senderNewPoints,
        transactions: nextSenderTx,
      });
    }

    res.json({
      success: true,
      newPoints: recipientNewPoints,
      message: `Successfully updated points for user ${recipientCanonical}`,
    });
  } catch (error) {
    console.error("❌ Error updating user points:", error);
    res.status(500).json({
      error: "Failed to update user points",
      details: error.message,
    });
  }
});

// Stripe initialization (kept for future reactivation)
let stripe = null;
if (ONLINE_PAYMENTS_ENABLED) {
  try {
    stripe = new Stripe(STRIPE_SECRET_KEY, { apiVersion: "2024-09-30.acacia" });
    console.log("✅ Stripe initialized");
  } catch (error) {
    console.error("⚠️ Stripe init error:", error.message);
  }
} else {
  console.log("ℹ️ Stripe client not initialized because online payments are disabled.");
}


// Payment sheet endpoint (for native apps)
app.post("/payment-sheet", attachAuthIfPresent, async (req, res) => {
  try {
    if (process.env.REQUIRE_STRICT_PAYMENT_AUTH === "true" && !req.auth) {
      return res.status(401).json({ error: "Authentication required" });
    }
    if (!ONLINE_PAYMENTS_ENABLED) return sendOnlinePaymentsUnavailable(res);
    if (!stripe) return res.status(503).json({ error: "Stripe is not configured" });
    const { amount, currency, points } = req.body;

    if (!amount) return res.status(400).json({ error: "Amount is required" });

    const usedCurrency = currency || "sek";

    let paymentMethodTypes;
    if (usedCurrency === "sek") {
      paymentMethodTypes = ["card", "klarna", "link"];
    } else if (usedCurrency === "eur") {
      paymentMethodTypes = [
        "card", "klarna", "bancontact", "eps", "giropay",
        "ideal", "p24", "sepa_debit", "sofort", "link"
      ];
    } else {
      paymentMethodTypes = ["card", "link"];
    }

    const customer = await stripe.customers.create();

    const ephemeralKey = await stripe.ephemeralKeys.create(
      { customer: customer.id },
      { apiVersion: "2024-09-30.acacia" }
    );

    // Convert amount to smallest currency unit (öre for SEK)
    const stripeAmount = usedCurrency === "sek" ? amount * 100 : amount;

    const paymentIntent = await stripe.paymentIntents.create({
      amount: stripeAmount,
      currency: usedCurrency,
      customer: customer.id,
      payment_method_types: paymentMethodTypes,
      metadata: {
        integration: "mobile_payment_sheet",
        ...(points ? { points: String(points) } : {}),
        ...(req.auth ? { canonicalUserId: req.auth.canonicalUserId, clerkUserId: req.auth.clerkUserId } : {}),
      }
    });

    res.json({
      paymentIntentId: paymentIntent.id,
      paymentIntent: paymentIntent.client_secret,
      ephemeralKey: ephemeralKey.secret,
      customer: customer.id,
      publishableKey: process.env.STRIPE_PUBLISHABLE_KEY || process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// Checkout session endpoint (for web)
app.post("/create-checkout-session", attachAuthIfPresent, async (req, res) => {
  try {
    if (process.env.REQUIRE_STRICT_PAYMENT_AUTH === "true" && !req.auth) {
      return res.status(401).json({ error: "Authentication required" });
    }
    if (!ONLINE_PAYMENTS_ENABLED) return sendOnlinePaymentsUnavailable(res);
    if (!stripe) return res.status(503).json({ error: "Stripe is not configured" });
    const { amount, currency, successUrl, cancelUrl, points , service , isWallet } = req.body;
    console.log("📡 [SERVER] Received checkout request:", { amount, currency, points  });

    if (!amount) return res.status(400).json({ error: "Amount is required" });

    const usedCurrency = currency || "sek";
    // Amount is already in cents from the client
    const stripeAmount = amount;
    console.log("💰 [SERVER] Stripe amount (cents):", stripeAmount);

    const displayAmount = (amount / 100).toFixed(2);
    const displayPoints = points || Math.round(amount / 100 * 10);
    console.log("🎯 [SERVER] Display amount:", displayAmount, "Display points:", displayPoints);

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ["card"],
      line_items: [
        {
          price_data: {
            currency: usedCurrency,
            product_data: {
              name: isWallet ? `${displayPoints} Poäng - Tunisiska Mega Service` : `${service || 'Tjänst'} - Tunisiska Mega Service`,
              description: isWallet ? `Köp ${displayPoints} poäng för ${displayAmount} ${usedCurrency.toUpperCase()}` : `Betalning för ${service || 'Tjänst'} - ${displayAmount} ${usedCurrency.toUpperCase()}`,
            },
            unit_amount: stripeAmount,
          },
          quantity: 1,
        },
      ],
      mode: "payment",
      success_url: successUrl || `${process.env.EXPO_PUBLIC_SERVER_URL || 'http://localhost:3000'}/payment-success?session_id={CHECKOUT_SESSION_ID}&points=${displayPoints}&amount=${displayAmount}`,
      cancel_url: cancelUrl || `${process.env.EXPO_PUBLIC_SERVER_URL || 'http://localhost:3000'}/payment-cancel`,
      metadata: {
        integration: "web_checkout",
        points: displayPoints.toString(),
        amount_sek: displayAmount,
        ...(req.auth ? { canonicalUserId: req.auth.canonicalUserId, clerkUserId: req.auth.clerkUserId } : {}),
      }
    });

    console.log("✅ [SERVER] Checkout session created:", session.id, "URL:", session.url);
    res.json({
      sessionId: session.id,
      url: session.url
    });
  } catch (err) {
    console.error("❌ [SERVER] Checkout session error:", err);
    res.status(500).json({ error: err.message });
  }
});

// ─── WhatsApp gateway ────────────────────────────────────────────────────────
// Inbound WhatsApp media becomes News. The server holds a WhatsApp Web session
// (Baileys, Hermes-style): an allowlisted admin sends a photo or video to the
// linked business number, the media is copied into Sanity and published as an
// `announcement` — the same document the app's News tab already reads.
// No Meta app, no tokens, no webhook URL: pairing happens once by QR or code.

/** Cap inbound media at 16 MB. */
const WHATSAPP_MAX_BYTES = 16 * 1024 * 1024;

function whatsappConfig() {
  return {
    admins: (process.env.WHATSAPP_ADMIN_NUMBERS || "")
      .split(",")
      .map((number) => number.trim() === "*" ? "*" : number.replace(/[^0-9]/g, ""))
      .filter(Boolean),
  };
}

/** A write-capable Sanity client, or null when the deployment has no token. */
function sanityWriteClient() {
  const { projectId, dataset, token } = getSanityEnv();
  if (!projectId || !dataset || !token) return null;
  return createClient({ projectId, dataset, token, apiVersion: "2023-05-03", useCdn: false });
}

function slugify(value) {
  return String(value)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function extensionFor(contentType) {
  const type = String(contentType).toLowerCase();
  if (type.includes("png")) return "png";
  if (type.includes("webp")) return "webp";
  if (type.includes("quicktime")) return "mov";
  if (type.includes("3gpp")) return "3gp";
  return type.startsWith("video/") ? "mp4" : "jpg";
}

/** Turn one inbound photo/video into a published announcement. */
export async function publishWhatsappMedia({ from, messageId, kind, buffer, contentType, filename, caption }, client) {
  if (!buffer || !buffer.byteLength) return { skipped: "message carried no media" };
  if (buffer.byteLength > WHATSAPP_MAX_BYTES) return { skipped: "media is larger than 16 MB" };

  // One document per WhatsApp message: a retry or duplicate delivery must
  // update nothing rather than publish the same photo twice.
  const docId = `whatsapp-${String(messageId || Date.now()).replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  const existing = await client.getDocument(docId).catch(() => null);
  if (existing) return { skipped: "already published", docId };

  const safeName = String(filename || "").replace(/[^a-zA-Z0-9_.-]/g, "").slice(-64);
  const asset = await client.assets.upload(
    kind === "image" ? "image" : "file",
    buffer,
    { filename: safeName || `${docId}.${extensionFor(contentType)}`, contentType },
  );

  const cleanCaption = String(caption || "").trim();
  const title = cleanCaption.split("\n")[0].slice(0, 90).trim() || (kind === "image" ? "Nytt foto" : "Ny video");
  const publishedAt = new Date().toISOString();

  await client.createIfNotExists({
    _id: docId,
    _type: "announcement",
    title,
    slug: { _type: "slug", current: `${slugify(title) || "nytt-inlagg"}-${docId.slice(-6)}` },
    message: cleanCaption,
    description: cleanCaption,
    date: publishedAt,
    publishedAt,
    status: "published",
    isImportant: false,
    icon: "logo-whatsapp",
    source: "whatsapp",
    whatsappSender: from,
    media: {
      _type: "media",
      type: kind,
      ...(kind === "image"
        ? { image: { _type: "image", asset: { _type: "reference", _ref: asset._id } } }
        : { video: { _type: "file", asset: { _type: "reference", _ref: asset._id } } }),
    },
  });

  console.log(`✅ [WHATSAPP] Published ${kind} from ${from} as ${docId}`);
  return { docId, title };
}

function normalizePhone(value) {
  return String(value || "").replace(/[^0-9]/g, "");
}

function maskPhone(phone) {
  const digits = normalizePhone(phone);
  return digits.length > 4 ? `${digits.slice(0, 3)}•••${digits.slice(-3)}` : digits;
}

/** Env allowlist, a number added through the panel, or "any number" mode. */
async function isAuthorizedSender(sender, config, client) {
  // The currently connected WhatsApp number is ALWAYS authorized
  const currentBusiness = normalizePhone(bridgeStatus().businessNumber || "");
  const senderDigits = normalizePhone(sender);
  if (currentBusiness && senderDigits) {
    if (currentBusiness === senderDigits || senderDigits.endsWith(currentBusiness) || currentBusiness.endsWith(senderDigits)) {
      return true;
    }
  }

  // `*` in WHATSAPP_ADMIN_NUMBERS, or the panel's "any number" switch.
  if (config.admins.includes("*")) return true;
  const settings = await client
    .fetch('*[_type == "whatsappSettings" && !(_id in path("drafts.**"))][0]{allowAll}')
    .catch(() => null);
  if (settings?.allowAll === true) return true;
  const record = await client
    .fetch('*[_type == "whatsappAdmin" && phone == $phone][0]{verifiedAt}', { phone: sender })
    .catch(() => null);
  return Boolean(record?.verifiedAt);
}

async function handleBridgeMessage({ from, messageId, kind, text, isSelf, ...media }) {
  const client = sanityWriteClient();
  if (!client) {
    console.error("❌ [WHATSAPP] Sanity write token is not configured");
    return { error: "Sanity write token is not configured" };
  }
  const config = whatsappConfig();

  if (!(await isAuthorizedSender(from, config, client))) {
    console.log(`⚠️ [WHATSAPP] Blocked: +${from} is not in the allowlist`);
    return { skipped: "sender is not allowed", from: maskPhone(from) };
  }

  // Plain texts never publish. Only reply with a hint to other users, NEVER to self
  if (kind === "text") {
    if (!isSelf) {
      await sendBridgeText(from, "Skicka ett foto eller en video här så publiceras det direkt som en nyhet i appen.");
    }
    return { noted: "ignored plain text" };
  }

  try {
    const result = await publishWhatsappMedia({ from, messageId, kind, ...media }, client);
    if (result?.docId && !result?.skipped) {
      await sendBridgeText(from, `✅ Publicerat som nyhet i appen!\n\n"${result.title || 'Nyhet'}"`);
    }
    return result;
  } catch (error) {
    console.error("❌ [WHATSAPP] Could not publish message:", error);
    if (!isSelf) {
      await sendBridgeText(from, `❌ Kunde inte publicera: ${error?.message || error}`);
    }
    return { error: error.message, from: maskPhone(from) };
  }
}

// QR for first-time pairing; null once the session is linked.
app.get("/api/whatsapp/qr", requireAuth, requireAdmin, (req, res) => {
  res.json(bridgeStatus());
});

// Pairing-code login: returns an 8-digit code to enter on the phone at
// WhatsApp → Linked devices → Link with phone number instead.
app.post("/api/whatsapp/pair", requireAuth, requireAdmin, async (req, res) => {
  try {
    const code = await requestPairingCode(req.body?.phone);
    console.log(`📱 [WHATSAPP] Pairing code issued for ${maskPhone(req.body?.phone)} — enter it on that phone now, it expires fast.`);
    res.json({ code });
  } catch (error) {
    res.status(400).json({ error: error?.message || "Could not issue a pairing code" });
  }
});

// Log out and wipe the session so the server pairs fresh.
app.post("/api/whatsapp/logout", requireAuth, requireAdmin, async (req, res) => {
  await logoutBridge();
  if (!process.env.VERCEL && process.env.WHATSAPP_BRIDGE_ENABLED !== "false") {
    startWhatsappBridge();
  }
  res.json({ loggedOut: true });
});

// Configuration summary for the admin panel. Never returns secret values.
app.get("/api/whatsapp/status", requireAuth, requireAdmin, async (req, res) => {
  const config = whatsappConfig();
  const client = sanityWriteClient();
  const bridge = bridgeStatus();

  const numbers = client
    ? await client
        .fetch('*[_type == "whatsappAdmin" && defined(verifiedAt)] | order(verifiedAt desc){phone, verifiedAt}')
        .catch(() => [])
    : [];

  const settings = client
    ? await client
        .fetch('*[_type == "whatsappSettings" && !(_id in path("drafts.**"))][0]{allowAll}')
        .catch(() => null)
    : null;

  // A deployment can answer this endpoint while having no session at all;
  // say so explicitly instead of letting the panel spin forever.
  const bridgeActive = bridgeInfo().active;
  const bridgeNote = bridgeActive
    ? null
    : process.env.VERCEL
      ? `This server is a Vercel deployment, which cannot hold a WhatsApp session. Run the gateway with npm run server on your computer or an always-on host, and open this screen from there.`
      : process.env.WHATSAPP_BRIDGE_ENABLED === "false"
        ? "The WhatsApp session is disabled here (WHATSAPP_BRIDGE_ENABLED=false)."
        : "The WhatsApp session did not start — check the server log.";

  res.json({
    connected: bridge.connected,
    bridgeActive,
    bridgeNote,
    businessNumber: bridge.businessNumber || process.env.WHATSAPP_BUSINESS_NUMBER || null,
    lastError: bridge.lastError,
    sanityWritable: Boolean(client),
    allowAll: settings?.allowAll === true || config.admins.includes("*"),
    adminNumbers: config.admins.filter((number) => number !== "*").length,
    numbers: Array.isArray(numbers) ? numbers : [],
    ready: Boolean(bridge.connected && client),
  });
});

// "Any number may publish" — no list to maintain. Admin-gated by the app.
app.post("/api/whatsapp/settings", requireAuth, requireAdmin, async (req, res) => {
  const client = sanityWriteClient();
  if (!client) return res.status(503).json({ error: "Sanity write access is not configured" });

  const allowAll = req.body?.allowAll === true;
  await client.createOrReplace({
    _id: "whatsapp-settings",
    _type: "whatsappSettings",
    allowAll,
    updatedAt: new Date().toISOString(),
  });

  res.json({ allowAll });
});

// The panel is admin-gated and Meta asserts the sender number on every
// delivery, so adding a number here is all it takes: only the real owner of
// that number can publish from it. No codes, no expiry, nothing to type on
// the phone.
app.post("/api/whatsapp/numbers", requireAuth, requireAdmin, async (req, res) => {
  const client = sanityWriteClient();
  if (!client) return res.status(503).json({ error: "Sanity write access is not configured" });

  const phone = normalizePhone(req.body?.phone);
  if (phone.length < 8) {
    return res.status(400).json({ error: "Enter a phone number with the country code" });
  }

  await client.createOrReplace({
    _id: `whatsapp-admin-${phone}`,
    _type: "whatsappAdmin",
    phone,
    verifiedAt: new Date().toISOString(),
    requestedAt: new Date().toISOString(),
  });

  res.json({
    phone,
    masked: maskPhone(phone),
    businessNumber: process.env.WHATSAPP_BUSINESS_NUMBER || process.env.EXPO_PUBLIC_SUPPORT_WHATSAPP || null,
  });
});

// Forget a number: it can no longer publish until it verifies again.
app.delete("/api/whatsapp/numbers/:phone", requireAuth, requireAdmin, async (req, res) => {
  const client = sanityWriteClient();
  if (!client) return res.status(503).json({ error: "Sanity write access is not configured" });

  const phone = normalizePhone(req.params.phone);
  await client.delete(`whatsapp-admin-${phone}`).catch(() => {});
  res.json({ removed: maskPhone(phone) });
});

export async function syncConnectedNumberToSanity(number) {
  if (!number) return;
  const client = sanityWriteClient();
  if (!client) return;
  const digits = normalizePhone(number);
  const formatted = digits.startsWith("+") ? digits : `+${digits}`;
  try {
    const docs = await client.fetch('*[_type in ["helpSupport", "support"]]{_id, whatsapp}').catch(() => []);
    for (const doc of docs) {
      if (doc._id && doc.whatsapp !== formatted) {
        await client.patch(doc._id).set({ whatsapp: formatted }).commit();
        console.log(`📲 [SANITY] Dynamically updated ${doc._id}.whatsapp to ${formatted}`);
      }
    }
  } catch (err) {
    console.warn("⚠️ [SANITY] Could not sync dynamic WhatsApp number:", err?.message);
  }
}

// The bridge holds a live WhatsApp Web session, so it only starts where the
// process stays up (local `npm run server`, a VPS, …). Vercel serverless
// cannot keep the socket, so it skips the bridge and only serves the API.
/**
 * Start the session only once this process owns the port. If another server is
 * already listening, that one answers the app — starting a second session here
 * would just fight it for the same stored credentials.
 */
function startWhatsappBridge() {
  if (process.env.VERCEL) {
    console.log("ℹ️  [WHATSAPP] Vercel cannot hold a WhatsApp session — the bridge is skipped here. Run `npm run server` on an always-on host to link and publish.");
    return;
  }
  if (process.env.WHATSAPP_BRIDGE_ENABLED === "false") {
    console.log("ℹ️  [WHATSAPP] Bridge disabled by WHATSAPP_BRIDGE_ENABLED=false.");
    return;
  }
  console.log("🔌 [WHATSAPP] Starting the WhatsApp session (scan the QR in the admin panel)…");
  startBridge({
    onConnected: async (number) => {
      console.log(`🔄 [WHATSAPP] Dynamic number linked: +${number}`);
      await syncConnectedNumberToSanity(number);
    },
    onMessage: async (payload) => {
      try {
        await handleBridgeMessage(payload);
      } catch (error) {
        console.error("❌ [WHATSAPP] Could not handle a message:", error?.message || error);
      }
    },
  });
}

// Export for Vercel serverless deployment
export default app;

// Start server for local development. Vercel imports this module instead of
// running it, so keying off VERCEL (not NODE_ENV) keeps `npm run server`
// listening even when the environment is marked as production.
function startBridgeOnce() {
  if (globalThis.__whatsappBridgeStarted) return;
  globalThis.__whatsappBridgeStarted = true;
  startWhatsappBridge();
}

if (!process.env.VERCEL) {
  const servers = [];
  let gatewayUp = false;

  // 1. The WhatsApp gateway, always on its own port.
  const gatewayServer = app.listen(GATEWAY_PORT, "0.0.0.0", () => {
    gatewayUp = true;
    console.log(`🔌 WhatsApp gateway: http://localhost:${GATEWAY_PORT}`);
    console.log(`   (from a phone on the same Wi-Fi use your computer's IP with :${GATEWAY_PORT})`);
    startBridgeOnce();
  });
  servers.push(gatewayServer);
  gatewayServer.on("error", (err) => {
    if (err?.code === "EADDRINUSE") {
      console.error(`\n❌ WhatsApp gateway port ${GATEWAY_PORT} is already in use — another gateway is probably running.`);
      console.error(`   Stop it:  lsof -ti:${GATEWAY_PORT} | xargs kill`);
      console.error("   Or set WHATSAPP_GATEWAY_PORT to a free port.\n");
      process.exit(1);
    }
    console.error("❌ Gateway error:", err);
  });

  // 2. The rest of the API (payments, orders) keeps its usual port when free.
  if (GATEWAY_PORT !== PORT) {
    const apiServer = app.listen(PORT, "0.0.0.0", () => {
      console.log(`🚀 API on port ${PORT}`);
      console.log(`📍 Local: http://localhost:${PORT}`);
      startBridgeOnce();
    });
    apiServer.on("error", (err) => {
      if (err?.code === "EADDRINUSE") {
        console.warn(`⚠️  Port ${PORT} is used by another app (not this one) — payments/orders won't be served there.`);
        console.warn(`   The WhatsApp gateway keeps running on ${GATEWAY_PORT}.`);
        return;
      }
      console.error("❌ Server error:", err);
    });
    servers.push(apiServer);
  }

  setTimeout(() => {
    if (!gatewayUp) console.error(`❌ The WhatsApp gateway never started on ${GATEWAY_PORT}.`);
  }, 5000).unref?.();

  process.on("SIGINT", () => {
    console.log("🛑 Shutting down server...");
    Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve)))).then(() => {
      console.log("✅ Server closed");
      process.exit(0);
    });
  });
}
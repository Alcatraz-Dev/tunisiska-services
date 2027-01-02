/**
 * Server-side read authorization for the Sanity gateway.
 *
 * The production dataset is private-read; the gateway signs upstream requests
 * with a server-only token. This module decides which reads a caller may make:
 *   - anonymous: public CMS types only, and public documents by _id only;
 *   - signed-in non-admin: public CMS + own profile/orders/friend requests +
 *     broadcast notification history;
 *   - admin: everything except server-only recovery/identity records.
 *
 * It rejects unknown query shapes for sensitive types (allowlist), so a crafted
 * GROQ query cannot widen access. Responses are also checked after the upstream
 * read as a second line of defense.
 */

export const SANITY_PUBLIC_READ_TYPES = new Set([
  "announcement",
  "liveStatus",
  "shippingSchedule",
  "containerShippingSchedule",
  "terms",
  "policy",
  "footer",
  "helpSupport",
  "support",
  "notification",
]);

export const SANITY_ORDER_READ_TYPES = new Set([
  "shippingOrder",
  "taxiOrder",
  "moveOrder",
  "moveCleaningOrder",
  "containerShippingOrder",
]);

export const SANITY_SERVER_ONLY_READ_TYPES = new Set([
  "authIdentity",
  "identityGuard",
  "recoveryCode",
  "recoveryState",
  "recoveryAudit",
  "paymentRecord",
  "webhookEvent",
]);

export const SANITY_ADMIN_ONLY_READ_TYPES = new Set([
  "whatsappAdmin",
  "whatsappSettings",
]);

const SENSITIVE_READ_TYPES = new Set([
  "users",
  ...SANITY_ORDER_READ_TYPES,
  "friendRequest",
  "notificationHistory",
  ...SANITY_SERVER_ONLY_READ_TYPES,
  ...SANITY_ADMIN_ONLY_READ_TYPES,
]);

const FORBIDDEN_PUBLIC_IDENTIFIERS =
  /\b(expoPushToken|password|clerkId|clerkProdId|isAdmin|driverLocation|points|referrals|transactions)\b/;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collapse(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

/** Extract every `*[...]` filter expression, respecting strings and nesting. */
export function extractBracketFilters(query) {
  const text = String(query || "");
  const filters = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "*") continue;
    let j = i + 1;
    while (j < text.length && /\s/.test(text[j])) j += 1;
    if (text[j] !== "[") continue;
    let depth = 0;
    let quote = null;
    let end = -1;
    for (let k = j; k < text.length; k += 1) {
      const ch = text[k];
      if (quote) {
        if (ch === "\\") {
          k += 1;
          continue;
        }
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "[") depth += 1;
      else if (ch === "]") {
        depth -= 1;
        if (depth === 0) {
          end = k;
          break;
        }
      }
    }
    if (end === -1) return { filters: [], error: "Unbalanced GROQ filter" };
    filters.push(text.slice(j + 1, end));
    i = end;
  }
  return { filters, error: null };
}

function collectTypes(expr, params) {
  const types = [];
  let rest = expr.replace(/_type\s*==\s*"([^"]+)"/g, (_m, type) => {
    types.push(type);
    return " ";
  });
  rest = rest.replace(/_type\s*==\s*\$([A-Za-z0-9_]+)/g, (_m, name) => {
    const value = paramValue(params, name);
    types.push(value || "__UNSUPPORTED__");
    return " ";
  });
  rest = rest.replace(/_type\s+in\s+\[([^\]]*)\]/g, (_m, list) => {
      const items = [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
      const stripped = list.replace(/"[^"]*"/g, "").replace(/[\s,]/g, "");
      if (items.length === 0 || stripped) {
        // Unsupported list syntax (variables, nested expressions).
        types.push("__UNSUPPORTED__");
      }
      types.push(...items);
      return " ";
    });
  return { types, rest };
}

function hasUnexpectedTypeUse(rest) {
  return /_type\b/.test(rest);
}

function paramValue(params, name) {
  if (!params || !Object.prototype.hasOwnProperty.call(params, name)) return undefined;
  const value = params[name];
  return typeof value === "string" ? value : undefined;
}

function canLookup(types, allowedSet) {
  return types.length > 0 && types.every((type) => allowedSet.has(type));
}

const ID_LOOKUP_RE =
  /^_id\s*==\s*\$([A-Za-z0-9_]+)(?:\s*&&\s*!\(\s*_id\s+in\s+path\(\s*"drafts\.\*\*"\s*\)\s*\))?$/;

const USERS_OWN_PATTERNS = [
  /^_type\s*==\s*"users"\s*&&\s*clerkId\s*==\s*\$([A-Za-z0-9_]+)$/,
  /^_type\s*==\s*"users"\s*&&\s*\(\s*clerkId\s*==\s*\$([A-Za-z0-9_]+)\s*\|\|\s*clerkProdId\s*==\s*\$([A-Za-z0-9_]+)\s*\)$/,
  /^_type\s*==\s*"users"\s*&&\s*\(\s*clerkId\s*==\s*\$([A-Za-z0-9_]+)\s*\|\|\s*\(\s*defined\(\s*\$([A-Za-z0-9_]+)\s*\)\s*&&\s*clerkProdId\s*==\s*\$([A-Za-z0-9_]+)\s*\)\s*\)$/,
];

const FRIEND_SELF_PATTERNS = [
  /^_type\s*==\s*"friendRequest"\s*&&\s*\(\s*fromUserId\s*==\s*\$([A-Za-z0-9_]+)\s*\|\|\s*toUserId\s*==\s*\$([A-Za-z0-9_]+)\s*\)$/,
  /^_type\s*==\s*"friendRequest"\s*&&\s*status\s*==\s*"accepted"\s*&&\s*\(\s*fromUserId\s*==\s*\$([A-Za-z0-9_]+)\s*\|\|\s*toUserId\s*==\s*\$([A-Za-z0-9_]+)\s*\)$/,
  /^_type\s*==\s*"friendRequest"\s*&&\s*status\s*==\s*"accepted"\s*&&\s*\(\s*\(\s*fromUserId\s*==\s*\$([A-Za-z0-9_]+)\s*&&\s*toUserId\s*==\s*\$([A-Za-z0-9_]+)\s*\)\s*\|\|\s*\(\s*fromUserId\s*==\s*\$([A-Za-z0-9_]+)\s*&&\s*toUserId\s*==\s*\$([A-Za-z0-9_]+)\s*\)\s*\)$/,
];

const SHIPPING_TRACKING_RE =
  /^_type\s*==\s*"shippingOrder"\s*&&\s*\(\s*trackingNumber\s*==\s*\$([A-Za-z0-9_]+)\s*\|\|\s*_id\s*==\s*\$([A-Za-z0-9_]+)\s*\)$/;

const SHIPPING_ACTIVE_MAP_RE =
  /^_type\s*==\s*"shippingOrder"\s*&&\s*\(\s*status\s*==\s*"confirmed"\s*\|\|\s*status\s*==\s*"in_progress"\s*\)$/;

function orderOwnPattern(type) {
  return new RegExp(
    `^_type\\s*==\\s*"${escapeRegExp(type)}"\\s*&&\\s*userId\\s*==\\s*\\$([A-Za-z0-9_]+)$`,
  );
}

function orderByIdPattern(type) {
  return new RegExp(
    `^_type\\s*==\\s*"${escapeRegExp(type)}"\\s*&&\\s*_id\\s*==\\s*\\$([A-Za-z0-9_]+)$`,
  );
}

function authIds(auth) {
  return {
    canonical: auth?.canonicalUserId || "",
    clerk: auth?.clerkUserId || "",
  };
}

function checkUsersOwn(expr, params, auth) {
  const { canonical, clerk } = authIds(auth);
  for (const pattern of USERS_OWN_PATTERNS) {
    const match = pattern.exec(expr);
    if (!match) continue;
    const names = match.slice(1).filter(Boolean);
    // Every referenced param must be the caller's own id family.
    const normalized = names.map((name) => paramValue(params, name));
    if (normalized.some((value) => value === undefined || value === "")) return false;
    // clerkId must be canonical; clerkProdId params may be canonical or the
    // production Clerk id.
    const uniqueNames = [...new Set(names)];
    for (const name of uniqueNames) {
      const value = paramValue(params, name);
      const isClerkFieldOnly =
        pattern === USERS_OWN_PATTERNS[0] && name === match[1];
      if (isClerkFieldOnly) {
        if (value !== canonical) return false;
      } else if (value !== canonical && value !== clerk) {
        return false;
      }
    }
    if (pattern === USERS_OWN_PATTERNS[0]) return paramValue(params, match[1]) === canonical;
    if (pattern === USERS_OWN_PATTERNS[1]) {
      return (
        paramValue(params, match[1]) === canonical &&
        [canonical, clerk].includes(paramValue(params, match[2]))
      );
    }
    return (
      paramValue(params, match[1]) === canonical &&
      [canonical, clerk].includes(paramValue(params, match[2])) &&
      [canonical, clerk].includes(paramValue(params, match[3]))
    );
  }
  return false;
}

function checkFriendSelf(expr, params, auth) {
  const { canonical } = authIds(auth);
  for (const pattern of FRIEND_SELF_PATTERNS) {
    const match = pattern.exec(expr);
    if (!match) continue;
    const values = match.slice(1).filter(Boolean).map((name) => paramValue(params, name));
    if (values.some((value) => value === undefined || value === "")) return false;
    if (pattern === FRIEND_SELF_PATTERNS[2]) {
      return values[0] === canonical && values[3] === canonical;
    }
    return values.every((value) => value === canonical);
  }
  return false;
}

function validateFilterExpr({
  expr,
  auth,
  params,
  decision,
}) {
  const collapsed = collapse(expr);
  const { types, rest } = collectTypes(collapsed, params);
  if (types.includes("__UNSUPPORTED__")) {
    return { allow: false, status: 403, error: "Unsupported Sanity read filter" };
  }
  if (hasUnexpectedTypeUse(rest)) {
    return { allow: false, status: 403, error: "Unsupported Sanity read filter" };
  }

  // No _type filter: only a direct _id lookup of a public document is allowed.
  if (types.length === 0) {
    const idMatch = ID_LOOKUP_RE.exec(collapsed);
    if (idMatch) {
      const id = paramValue(params, idMatch[1]);
      if (!id) return { allow: false, status: 403, error: "Missing document id" };
      decision.idLookupIds.push(id);
      decision.publicOnlyIds = true;
      return { allow: true };
    }
    return { allow: false, status: 403, error: "Sanity read filter must name a document type" };
  }

  if (types.some((type) => SANITY_SERVER_ONLY_READ_TYPES.has(type))) {
    return { allow: false, status: 403, error: "This content is managed by the server" };
  }

  if (auth?.isAdmin) return { allow: true };

  if (types.some((type) => SANITY_ADMIN_ONLY_READ_TYPES.has(type))) {
    return { allow: false, status: 403, error: "Administrator access required for this content" };
  }

  if (canLookup(types, SANITY_PUBLIC_READ_TYPES)) {
    if (FORBIDDEN_PUBLIC_IDENTIFIERS.test(collapsed)) {
      return { allow: false, status: 403, error: "Unsupported Sanity read filter" };
    }
    return { allow: true };
  }

  if (!auth) {
    return { allow: false, status: 401, error: "Authentication required for this Sanity read" };
  }

  const allowedNonAdmin = new Set([
    ...SANITY_PUBLIC_READ_TYPES,
    "users",
    ...SANITY_ORDER_READ_TYPES,
    "friendRequest",
    "notificationHistory",
  ]);
  if (!types.every((type) => allowedNonAdmin.has(type))) {
    return { allow: false, status: 403, error: "This Sanity read is not allowed" };
  }

  // Broadcast notification history is readable by any signed-in user.
  if (types.length === 1 && types[0] === "notificationHistory") {
    return { allow: true };
  }

  // Sensitive reads must match an allowed ownership template and must not mix
  // several sensitive types in one filter.
  const sensitiveTypes = [...new Set(types.filter((type) => SENSITIVE_READ_TYPES.has(type)))];
  if (sensitiveTypes.length !== 1) {
    return { allow: false, status: 403, error: "Sanity read filter is not allowed" };
  }
  const sensitiveType = sensitiveTypes[0];

  if (sensitiveType === "users") {
    if (!checkUsersOwn(collapsed, params, auth)) {
      return { allow: false, status: 403, error: "Cannot read another user's record" };
    }
    decision.sensitiveTypes.add("users");
    return { allow: true };
  }

  if (SANITY_ORDER_READ_TYPES.has(sensitiveType)) {
    const own = orderOwnPattern(sensitiveType).exec(collapsed);
    if (own) {
      const { canonical } = authIds(auth);
      if (paramValue(params, own[1]) !== canonical) {
        return { allow: false, status: 403, error: "Cannot read another user's record" };
      }
      decision.sensitiveTypes.add(sensitiveType);
      return { allow: true };
    }
    const byId = orderByIdPattern(sensitiveType).exec(collapsed);
    if (byId) {
      if (!paramValue(params, byId[1])) {
        return { allow: false, status: 403, error: "Missing order id" };
      }
      decision.sensitiveTypes.add(sensitiveType);
      decision.verifyOwnerOnResult.add(sensitiveType);
      return { allow: true };
    }
    if (SHIPPING_TRACKING_RE.test(collapsed)) {
      const match = SHIPPING_TRACKING_RE.exec(collapsed);
      if (!paramValue(params, match[1]) && !paramValue(params, match[2])) {
        return { allow: false, status: 403, error: "Missing tracking code" };
      }
      decision.sensitiveTypes.add("shippingOrder");
      decision.trackingCapability = true;
      return { allow: true };
    }
    if (SHIPPING_ACTIVE_MAP_RE.test(collapsed)) {
      // Existing public map view: now requires a signed-in session.
      decision.sensitiveTypes.add("shippingOrder");
      return { allow: true };
    }
    return { allow: false, status: 403, error: "Sanity order read filter is not allowed" };
  }

  if (sensitiveType === "friendRequest") {
    if (!checkFriendSelf(collapsed, params, auth)) {
      return { allow: false, status: 403, error: "Cannot read another user's friend requests" };
    }
    decision.sensitiveTypes.add("friendRequest");
    return { allow: true };
  }

  return { allow: false, status: 403, error: "Sanity read is not allowed" };
}

/**
 * Authorize a Sanity query read. Returns { allow, status?, error?, decision }.
 */
export function authorizeSanityQueryRead({ auth, query, params }) {
  const decision = {
    sensitiveTypes: new Set(),
    verifyOwnerOnResult: new Set(),
    idLookupIds: [],
    publicOnlyIds: false,
    trackingCapability: false,
    isAdmin: Boolean(auth?.isAdmin),
  };
  if (typeof query !== "string" || !query.trim()) {
    return { allow: false, status: 400, error: "Missing Sanity query", decision };
  }
  const { filters, error } = extractBracketFilters(query);
  if (error) return { allow: false, status: 400, error, decision };
  if (filters.length === 0) {
    return { allow: false, status: 403, error: "Unsupported Sanity query", decision };
  }
  for (const expr of filters) {
    const result = validateFilterExpr({ expr, auth, params, decision });
    if (!result.allow) return { ...result, decision };
  }
  return { allow: true, decision };
}

/** Authorize a single-document read (/data/doc). */
export function authorizeSanityDocumentRead(auth, doc) {
  const type = doc?._type;
  if (!type) return { allow: false, status: 403, error: "This Sanity read is not allowed" };
  if (SANITY_SERVER_ONLY_READ_TYPES.has(type)) {
    return { allow: false, status: 403, error: "This content is managed by the server" };
  }
  if (auth?.isAdmin) return { allow: true };
  if (SANITY_ADMIN_ONLY_READ_TYPES.has(type)) {
    return { allow: false, status: 403, error: "Administrator access required for this content" };
  }
  if (SANITY_PUBLIC_READ_TYPES.has(type)) return { allow: true };
  if (!auth) return { allow: false, status: 401, error: "Authentication required for this Sanity read" };
  const { canonical, clerk } = authIds(auth);
  if (type === "users") {
    if (doc.clerkId === canonical || (doc.clerkProdId && doc.clerkProdId === clerk)) {
      return { allow: true };
    }
    return { allow: false, status: 403, error: "Cannot read another user's record" };
  }
  if (SANITY_ORDER_READ_TYPES.has(type)) {
    if (doc.userId && doc.userId === canonical) return { allow: true };
    return { allow: false, status: 403, error: "Cannot read another user's record" };
  }
  if (type === "friendRequest") {
    if (doc.fromUserId === canonical || doc.toUserId === canonical) return { allow: true };
    return { allow: false, status: 403, error: "Cannot read another user's friend requests" };
  }
  if (type === "notificationHistory") return { allow: true };
  return { allow: false, status: 403, error: "This Sanity read is not allowed" };
}

function walkDocs(value, visit) {
  if (Array.isArray(value)) {
    for (const item of value) walkDocs(item, visit);
    return;
  }
  if (!value || typeof value !== "object") return;
  visit(value);
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (child && typeof child === "object") walkDocs(child, visit);
  }
}

/**
 * Second-line check of the upstream response body for sensitive reads.
 * Returns null when allowed, or an error string.
 */
export function validateSanityReadResult({ auth, decision, result }) {
  if (!decision || decision.isAdmin) return null;
  const { canonical, clerk } = authIds(auth);
  let denied = null;

  walkDocs(result, (doc) => {
    if (denied) return;
    const type = doc._type;
    if (typeof type !== "string") return;
    if (SANITY_SERVER_ONLY_READ_TYPES.has(type)) {
      denied = "This content is managed by the server";
      return;
    }
    if (SANITY_ADMIN_ONLY_READ_TYPES.has(type)) {
      denied = "Administrator access required for this content";
      return;
    }
    if (decision.publicOnlyIds && !SANITY_PUBLIC_READ_TYPES.has(type)) {
      denied = "This Sanity read is not allowed";
      return;
    }
    if (!decision.sensitiveTypes.has(type)) return;
    if (type === "users") {
      const hasIdentity = doc.clerkId !== undefined || doc.clerkProdId !== undefined;
      if (hasIdentity && doc.clerkId !== canonical && doc.clerkProdId !== clerk && doc.clerkProdId !== canonical) {
        denied = "Cannot read another user's record";
      }
      return;
    }
    if (SANITY_ORDER_READ_TYPES.has(type)) {
      if (doc.userId !== undefined && doc.userId !== canonical) {
        denied = "Cannot read another user's record";
      }
      return;
    }
    if (type === "friendRequest") {
      if (
        doc.fromUserId !== undefined &&
        doc.toUserId !== undefined &&
        doc.fromUserId !== canonical &&
        doc.toUserId !== canonical
      ) {
        denied = "Cannot read another user's friend requests";
      }
    }
  });

  return denied;
}

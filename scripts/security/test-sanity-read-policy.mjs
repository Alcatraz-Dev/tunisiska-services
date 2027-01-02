#!/usr/bin/env node
/**
 * Unit tests for the Sanity gateway read policy. No network, no data.
 *
 * Usage: node scripts/security/test-sanity-read-policy.mjs
 */
import assert from "node:assert/strict";
import {
  authorizeSanityQueryRead,
  authorizeSanityDocumentRead,
  validateSanityReadResult,
} from "../../sanityReadPolicy.mjs";

const auth = { canonicalUserId: "user_canonical", clerkUserId: "user_prod", isAdmin: false };
const admin = { canonicalUserId: "user_admin", clerkUserId: "user_admin_prod", isAdmin: true };

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

function allow(a, query, params = {}) {
  const res = authorizeSanityQueryRead({ auth: a, query, params });
  assert.equal(res.allow, true, `${query} should allow: ${res.error || ""}`);
  return res;
}
function deny(a, query, params = {}, status) {
  const res = authorizeSanityQueryRead({ auth: a, query, params });
  assert.equal(res.allow, false, `${query} should deny`);
  if (status) assert.equal(res.status, status);
  return res;
}

check("anon public CMS read", () => {
  allow(null, `*[_type == "announcement" && !(_id in path("drafts.**"))] | order(date desc)[0...20]`);
  allow(null, `*[_type in ["shippingSchedule", "containerShippingSchedule"] && defined(departureTime)]`);
  allow(null, `*[_type in ["helpSupport", "support"] && !(_id in path("drafts.**"))][0]{ title }`);
});
check("anon trip by id", () => {
  const res = allow(null, `*[_id == $id && !(_id in path("drafts.**"))][0]{ _id, _type, route }`, { id: "trip1" });
  assert.deepEqual(res.decision.idLookupIds, ["trip1"]);
});
check("anon sensitive reads denied", () => {
  deny(null, `*[_type == "users" && clerkId == $clerkId][0]`, { clerkId: "user_canonical" }, 401);
  deny(null, `*[_type == "taxiOrder" && userId == $userId]`, { userId: "user_canonical" }, 401);
  deny(null, `*[_type == "friendRequest"]`, {}, 401);
  deny(null, `*[_type == "whatsappAdmin"]`, {}, 403);
  deny(null, `*[_type == "authIdentity"]`, {}, 403);
});
check("auth own users queries", () => {
  allow(auth, `*[_type == "users" && clerkId == $clerkId][0]`, { clerkId: "user_canonical" });
  allow(auth, `*[_type == "users" && clerkId == $id]{ _id }`, { id: "user_canonical" });
  allow(auth, `*[_type == "users" && (clerkId == $clerkId || clerkProdId == $prodId)][0]`, {
    clerkId: "user_canonical",
    prodId: "user_prod",
  });
  allow(
    auth,
    `*[_type == "users" && (clerkId == $clerkId || (defined($prodId) && clerkProdId == $prodId))][0]`,
    { clerkId: "user_canonical", prodId: "user_prod" },
  );
});
check("auth users cross-account denied", () => {
  deny(auth, `*[_type == "users" && clerkId == $clerkId][0]`, { clerkId: "user_other" }, 403);
  deny(auth, `*[_type == "users"] | order(_createdAt desc)`, {}, 403);
  deny(auth, `*[_type == "users" && defined(expoPushToken)]{ _id, expoPushToken }`, {}, 403);
  deny(auth, `*[_type == "users" && isDriver == true]{ _id, email, driverLocation }`, {}, 403);
  deny(
    auth,
    `*[_type == "users" && (clerkId == $clerkId || true)]`,
    { clerkId: "user_canonical" },
    403,
  );
  deny(
    auth,
    `*[_type == "users" && (clerkId == $clerkId || clerkProdId == $prodId)]`,
    { clerkId: "user_other", prodId: "user_prod" },
    403,
  );
});
check("auth own orders", () => {
  for (const type of ["shippingOrder", "taxiOrder", "moveOrder", "moveCleaningOrder", "containerShippingOrder"]) {
    allow(auth, `*[_type == "${type}" && userId == $userId] | order(createdAt desc)`, {
      userId: "user_canonical",
    });
    deny(auth, `*[_type == "${type}" && userId == $userId]`, { userId: "user_other" }, 403);
    allow(auth, `*[_type == "${type}" && _id == $orderId][0]`, { orderId: "order1" });
  }
});
check("auth tracking + active map", () => {
  allow(
    auth,
    `*[_type == "shippingOrder" && (trackingNumber == $code || _id == $code)][0]`,
    { code: "TRACK1" },
  );
  allow(auth, `*[_type == "shippingOrder" && (status == "confirmed" || status == "in_progress")]`);
});
check("auth all orders list denied", () => {
  deny(auth, `*[_type == "taxiOrder" && !(_id in path("drafts.**"))]{ ... }`, {}, 403);
  deny(
    auth,
    `{ "taxiOrders": *[_type == "taxiOrder" && !(_id in path("drafts.**"))] }`,
    {},
    403,
  );
});
check("auth friend requests", () => {
  allow(auth, `*[_type == "friendRequest" && (fromUserId == $userId || toUserId == $userId)]`, {
    userId: "user_canonical",
  });
  allow(
    auth,
    `*[_type == "friendRequest" && status == "accepted" && (fromUserId == $userId || toUserId == $userId)]`,
    { userId: "user_canonical" },
  );
  allow(
    auth,
    `*[_type == "friendRequest" && status == "accepted" && ((fromUserId == $userId && toUserId == $friendId) || (fromUserId == $friendId && toUserId == $userId))][0]`,
    { userId: "user_canonical", friendId: "user_friend" },
  );
  deny(auth, `*[_type == "friendRequest"]`, {}, 403);
  deny(
    auth,
    `*[_type == "friendRequest" && (fromUserId == $userId || toUserId == $userId)]`,
    { userId: "user_other" },
    403,
  );
});
check("auth notification history", () => {
  allow(auth, `*[_type == "notificationHistory" && (!defined(status) || status != "deleted")][0...50]`);
  allow(auth, `*[_type == "notificationHistory" && nativeNotifyId == $id][0]`, { id: "n1" });
});
check("auth admin-only and server-only denied", () => {
  deny(auth, `*[_type == "whatsappAdmin" && defined(verifiedAt)]`, {}, 403);
  deny(auth, `*[_type == "whatsappSettings" && !(_id in path("drafts.**"))][0]`, {}, 403);
  deny(auth, `*[_type == "authIdentity"]`, {}, 403);
  deny(auth, `*[_type == "recoveryCode"]`, {}, 403);
});
check("admin allowed except server-only", () => {
  allow(admin, `*[_type == "users"] | order(_createdAt desc)`);
  allow(admin, `*[_type == "whatsappAdmin" && defined(verifiedAt)]`);
  allow(admin, `*[_type in ["shippingOrder", "taxiOrder", "containerShippingOrder", "moveOrder", "moveCleaningOrder"]]`);
  allow(admin, `*[_type == $docType && _id == $id][0]`, { docType: "announcement", id: "x" });
  deny(admin, `*[_type == "authIdentity"]`, {}, 403);
});
check("unsupported / injected queries denied", () => {
  deny(auth, `*[_type == $docType && _id == $id][0]`, { docType: "users", id: "x" }, 403);
  deny(auth, `*[]`, {}, 403);
  deny(auth, `count(*[_type == "users"])`, {}, 403);
  // A _id lookup is allowed here only because the server then resolves the
  // document type before forwarding and refuses non-public types.
  const idLookup = allow(auth, `{ "leak": *[_id == $id]{ email } }`, { id: "users-1" });
  assert.deepEqual(idLookup.decision.idLookupIds, ["users-1"]);
  assert.equal(
    validateSanityReadResult({
      auth,
      decision: idLookup.decision,
      result: { _type: "users", email: "x" },
    }),
    "This Sanity read is not allowed",
  );
  deny(auth, `*[_type == "announcement" || *[_type == "users" && clerkId == $c]]`, { c: "user_canonical" }, 403);
  deny(auth, `*[_type != "announcement"]`, {}, 403);
  deny(auth, `*[_type == "users" && (clerkId == $c || clerkProdId == $p)]`, {
    c: "user_canonical",
    p: "user_other",
  }, 403);
  deny(auth, `*[_type == "shippingOrder" && _id == $id || true]`, { id: "x" }, 403);
});
check("result validation blocks cross-account data", () => {
  const own = allow(auth, `*[_type == "users" && clerkId == $clerkId][0]`, { clerkId: "user_canonical" });
  assert.equal(
    validateSanityReadResult({
      auth,
      decision: own.decision,
      result: { _type: "users", clerkId: "user_other" },
    }),
    "Cannot read another user's record",
  );
  const ownOrder = allow(auth, `*[_type == "shippingOrder" && _id == $orderId][0]`, { orderId: "o1" });
  assert.equal(
    validateSanityReadResult({
      auth,
      decision: ownOrder.decision,
      result: { _type: "shippingOrder", userId: "user_other" },
    }),
    "Cannot read another user's record",
  );
  assert.equal(
    validateSanityReadResult({
      auth,
      decision: ownOrder.decision,
      result: { _type: "shippingOrder", userId: "user_canonical" },
    }),
    null,
  );
});
check("document read authorization", () => {
  assert.equal(authorizeSanityDocumentRead(null, { _type: "announcement" }).allow, true);
  assert.equal(authorizeSanityDocumentRead(null, { _type: "users", clerkId: "user_canonical" }).allow, false);
  assert.equal(
    authorizeSanityDocumentRead(auth, { _type: "users", clerkId: "user_canonical" }).allow,
    true,
  );
  assert.equal(
    authorizeSanityDocumentRead(auth, { _type: "users", clerkId: "user_other" }).allow,
    false,
  );
  assert.equal(
    authorizeSanityDocumentRead(auth, { _type: "shippingOrder", userId: "user_canonical" }).allow,
    true,
  );
  assert.equal(
    authorizeSanityDocumentRead(auth, { _type: "shippingOrder", userId: "user_other" }).allow,
    false,
  );
  assert.equal(authorizeSanityDocumentRead(admin, { _type: "authIdentity" }).allow, false);
});

console.log(`\n${passed}/${passed} checks passed`);

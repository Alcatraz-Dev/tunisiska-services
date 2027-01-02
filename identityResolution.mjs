/**
 * Identity resolution for Clerk Production accounts that were never imported.
 *
 * Pure orchestration with injected dependencies so the security rules can be
 * tested against isolated fixtures without Clerk or Sanity access.
 */
export class CanonicalProfileError extends Error {
  constructor(code, message, statusCode = 409) {
    super(message);
    this.name = "CanonicalProfileError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function normalizedId(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function getVerifiedPrimaryEmail(clerkUser) {
  const emails = Array.isArray(clerkUser?.emailAddresses) ? clerkUser.emailAddresses : [];
  const primaryId = clerkUser?.primaryEmailAddressId;
  const primary = primaryId ? emails.find((item) => item?.id === primaryId) : emails[0];
  const email =
    typeof primary?.emailAddress === "string" ? primary.emailAddress.trim().toLowerCase() : "";
  if (!email) return "";
  const verification = primary?.verification || {};
  if (verification.status !== "verified") return "";
  return email;
}

export function isPrivateRelayEmail(email) {
  return /@privaterelay\.appleid\.com$/i.test(String(email || ""));
}

export async function resolveCanonicalForClerkUser({
  client,
  instanceId,
  clerkUser,
  fallbackUserId,
  getIdentityLink,
  isProtectedRecoveryIdentity,
  verifyLegacyDevEmailOwnership,
}) {
  const clerkUserId = clerkUser?.id || fallbackUserId || "";
  const link = await getIdentityLink(client, instanceId, clerkUserId);
  const linkedCanonical = normalizedId(link?.canonicalId);
  if (linkedCanonical) {
    return {
      canonicalUserId: linkedCanonical,
      canonicalDocId: normalizedId(link?.canonicalDocId) || null,
      link,
      linkedViaIdentityLink: true,
      identityStatus: "linked",
    };
  }
  const externalId = normalizedId(clerkUser?.externalId);
  if (externalId) {
    return {
      canonicalUserId: externalId,
      canonicalDocId: null,
      link: null,
      linkedViaIdentityLink: false,
      identityStatus: "imported_external_id",
    };
  }

  // Production identities that were never imported by the Clerk migration have
  // no external_id and no identity link. Resolve them explicitly before any
  // profile is created, so a returning user finds the original document.
  if (client && instanceId === "production" && clerkUserId) {
    const alreadyLinkedDocs = await client
      .fetch(
        `*[_type == "users" && clerkProdId == $p && recoveryPlaceholder != true]{_id, clerkId, clerkProdId, recoveryPlaceholder}`,
        { p: clerkUserId },
      )
      .catch(() => []);
    const linkedDocs = (alreadyLinkedDocs || []).filter(
      (doc) => doc?.recoveryPlaceholder !== true,
    );
    if (linkedDocs.length > 1) {
      return {
        canonicalUserId: clerkUserId,
        canonicalDocId: null,
        link: null,
        linkedViaIdentityLink: false,
        identityStatus: "owner_assisted_required",
      };
    }
    if (linkedDocs.length === 1) {
      const linkedCanonicalId = normalizedId(linkedDocs[0]?.clerkId);
      if (linkedCanonicalId) {
        return {
          canonicalUserId: linkedCanonicalId,
          canonicalDocId: normalizedId(linkedDocs[0]?._id) || null,
          link: null,
          linkedViaIdentityLink: false,
          identityStatus: "linked_prod_id",
        };
      }
      return {
        canonicalUserId: clerkUserId,
        canonicalDocId: null,
        link: null,
        linkedViaIdentityLink: false,
        identityStatus: "owner_assisted_required",
      };
    }

    const relayConfirmedDocs = await client
      .fetch(
        `*[_type == "users" && clerkId == $p && relayNewConfirmed == true && recoveryPlaceholder != true]{_id, clerkId}`,
        { p: clerkUserId },
      )
      .catch(() => []);
    const relayDocs = Array.isArray(relayConfirmedDocs) ? relayConfirmedDocs : [];
    if (relayDocs.length > 1) {
      return {
        canonicalUserId: clerkUserId,
        canonicalDocId: null,
        link: null,
        linkedViaIdentityLink: false,
        identityStatus: "owner_assisted_required",
      };
    }
    if (relayDocs.length === 1) {
      return {
        canonicalUserId: clerkUserId,
        canonicalDocId: normalizedId(relayDocs[0]?._id) || null,
        link: null,
        linkedViaIdentityLink: false,
        identityStatus: "new_relay_confirmed",
      };
    }

    const verifiedEmail = getVerifiedPrimaryEmail(clerkUser);
    if (verifiedEmail && isPrivateRelayEmail(verifiedEmail)) {
      // Apple Hide My Email cannot be matched by email. The secure recovery
      // flow must link an existing account, or the user must explicitly confirm
      // a new registration before a profile can be created.
      return {
        canonicalUserId: clerkUserId,
        canonicalDocId: null,
        link: null,
        linkedViaIdentityLink: false,
        identityStatus: "recovery_required",
      };
    }

    if (verifiedEmail) {
      const matches = await client
        .fetch(
          `*[_type == "users" && lower(email) == $email]{_id, clerkId, clerkProdId, isAdmin, recoveryPlaceholder}`,
          { email: verifiedEmail },
        )
        .catch(() => []);
      const candidates = (matches || []).filter(
        (doc) =>
          doc?.recoveryPlaceholder !== true &&
          typeof doc?.clerkId === "string" &&
          doc.clerkId.trim(),
      );
      const selfDocs = candidates.filter((doc) => doc.clerkId.trim() === clerkUserId);
      const legacyDocs = candidates.filter((doc) => doc.clerkId.trim() !== clerkUserId);
      const legacyCanonicalIds = [...new Set(legacyDocs.map((doc) => doc.clerkId.trim()))];

      if (legacyCanonicalIds.length === 1) {
        const canonicalId = legacyCanonicalIds[0];
        const isAdminAccount =
          legacyDocs.some((doc) => doc?.isAdmin === true) ||
          selfDocs.some((doc) => doc?.isAdmin === true);
        const linkedToOther = legacyDocs.some(
          (doc) => doc?.clerkProdId && doc.clerkProdId !== clerkUserId,
        );
        const ambiguousLegacyDocs = legacyDocs.length > 1;
        const ambiguousSelfDocs = selfDocs.length > 1;
        const protectedIdentity = isProtectedRecoveryIdentity
          ? isProtectedRecoveryIdentity({ canonicalId, productionClerkUserId: clerkUserId })
          : false;

        let ownershipVerified = false;
        if (
          !isAdminAccount &&
          !linkedToOther &&
          !ambiguousLegacyDocs &&
          !ambiguousSelfDocs &&
          !protectedIdentity &&
          typeof verifyLegacyDevEmailOwnership === "function"
        ) {
          ownershipVerified = await verifyLegacyDevEmailOwnership(canonicalId, verifiedEmail);
        }

        if (
          isAdminAccount ||
          linkedToOther ||
          ambiguousLegacyDocs ||
          ambiguousSelfDocs ||
          protectedIdentity ||
          !ownershipVerified
        ) {
          return {
            canonicalUserId: clerkUserId,
            canonicalDocId: null,
            link: null,
            linkedViaIdentityLink: false,
            identityStatus: "owner_assisted_required",
          };
        }

        const targetDoc = legacyDocs[0];
        if (targetDoc?._id) {
          await client
            .patch(targetDoc._id)
            .set({ clerkProdId: clerkUserId })
            .commit()
            .catch(() => {});
        }
        const linkedAt = new Date().toISOString();
        for (const doc of selfDocs) {
          if (!doc?._id) continue;
          await client
            .patch(doc._id)
            .set({
              recoveryPlaceholder: true,
              linkedToCanonicalId: canonicalId,
              linkedAt,
            })
            .commit()
            .catch(() => {});
        }
        return {
          canonicalUserId: canonicalId,
          canonicalDocId: normalizedId(targetDoc?._id) || null,
          link: null,
          linkedViaIdentityLink: false,
          identityStatus: "linked_verified_email",
        };
      }

      if (legacyCanonicalIds.length > 1) {
        return {
          canonicalUserId: clerkUserId,
          canonicalDocId: null,
          link: null,
          linkedViaIdentityLink: false,
          identityStatus: "owner_assisted_required",
        };
      }
    }
  }

  return {
    canonicalUserId: clerkUserId,
    canonicalDocId: null,
    link: null,
    linkedViaIdentityLink: false,
    identityStatus: "new_user",
  };
}

// Identities that already resolve to one existing or confirmed profile. They
// must not run self-service legacy recovery again.
const RESOLVED_IDENTITY_STATUSES = new Set([
  "linked",
  "linked_prod_id",
  "linked_verified_email",
  "imported_external_id",
  "new_relay_confirmed",
]);

export function canUseSelfServiceRecovery({ identityStatus, linkedViaIdentityLink } = {}) {
  if (linkedViaIdentityLink === true) return false;
  const status = typeof identityStatus === "string" ? identityStatus.trim() : "";
  if (!status || status === "unknown") return true;
  return !RESOLVED_IDENTITY_STATUSES.has(status);
}

function assertCanonicalProfileDoc(doc, canonicalUserId, canonicalDocId) {
  if (!doc) {
    throw new CanonicalProfileError(
      "canonical_profile_missing",
      "The verified canonical Sanity profile was not found",
    );
  }
  if (doc?._type !== "users") {
    throw new CanonicalProfileError(
      "canonical_profile_mismatch",
      "The verified canonical Sanity document is not a user profile",
    );
  }
  if (doc?.recoveryPlaceholder === true) {
    throw new CanonicalProfileError(
      "canonical_profile_placeholder",
      "The verified canonical Sanity document is a placeholder and cannot be authoritative",
    );
  }
  const matchesIdentity =
    normalizedId(doc?.clerkId) === canonicalUserId ||
    normalizedId(doc?.clerkProdId) === canonicalUserId;
  if (!matchesIdentity) {
    throw new CanonicalProfileError(
      "canonical_profile_mismatch",
      `The canonical Sanity document ${canonicalDocId} does not belong to the verified canonical identity`,
    );
  }
  return doc;
}

/**
 * Return the single authoritative Sanity user document.
 *
 * When the verified identity link provides canonicalDocId, that exact document
 * is used. Otherwise the lookup is only accepted if exactly one non-placeholder
 * document matches. Ambiguous matches fail closed; no points, admin, creation
 * date or query order is used to choose between records.
 */
export async function getSanityUserDocs(client, canonicalUserId, options = {}) {
  const canonicalId = normalizedId(canonicalUserId);
  if (!client || !canonicalId) return [];
  const canonicalDocId = normalizedId(options?.canonicalDocId);
  if (canonicalDocId) {
    const doc = await client.fetch(`*[_id == $docId][0]`, { docId: canonicalDocId });
    return [assertCanonicalProfileDoc(doc, canonicalId, canonicalDocId)];
  }
  const docs = await client.fetch(
    `*[_type == "users" && (clerkId == $id || clerkProdId == $id) && recoveryPlaceholder != true]`,
    { id: canonicalId },
  );
  const list = Array.isArray(docs) ? docs : [];
  if (list.length > 1) {
    throw new CanonicalProfileError(
      "canonical_profile_ambiguous",
      "Multiple non-placeholder Sanity profiles match this identity; refusing to choose one",
    );
  }
  return list;
}

export function isAdminFromUserDocs(docs, identityStatus) {
  if (
    identityStatus === "owner_assisted_required" ||
    identityStatus === "recovery_required"
  ) {
    return false;
  }
  const list = Array.isArray(docs) ? docs : [];
  if (list.length !== 1) return false;
  const canonicalDoc = list[0];
  return canonicalDoc?.isAdmin === true && canonicalDoc?.recoveryPlaceholder !== true;
}

const ensureUserDocInFlight = new Map();

export async function ensureSanityUserDoc(
  client,
  canonicalUserId,
  clerkUser,
  identityStatus,
  options = {},
) {
  const canonicalId = normalizedId(canonicalUserId);
  if (!client || !canonicalId) {
    throw new Error("Cannot ensure a Sanity user document without a client and canonical user ID");
  }
  const canonicalDocId = normalizedId(options?.canonicalDocId);
  const allowNewRelayProfile = options.allowNewRelayProfile === true;
  const verifiedEmail = getVerifiedPrimaryEmail(clerkUser);
  const confirmedNewRelay =
    identityStatus === "recovery_required" &&
    allowNewRelayProfile &&
    isPrivateRelayEmail(verifiedEmail);
  if (
    (identityStatus === "recovery_required" || identityStatus === "owner_assisted_required") &&
    !confirmedNewRelay
  ) {
    const blocked = new Error(
      identityStatus === "recovery_required"
        ? "This account needs secure account recovery before a profile can be created"
        : "This account needs owner-assisted identity reconciliation before a profile can be created",
    );
    blocked.statusCode = 409;
    blocked.code = identityStatus;
    throw blocked;
  }
  // Serialize concurrent calls for the same canonical identity/document in
  // this process. The deterministic document ID below also protects against
  // duplicate creation if two server processes race.
  const inFlightKey = `${canonicalId}|${canonicalDocId}`;
  const inFlight = ensureUserDocInFlight.get(inFlightKey);
  if (inFlight) return inFlight;

  const work = (async () => {
    const docs = await getSanityUserDocs(client, canonicalId, { canonicalDocId });
    if (docs.length > 0) {
      const primary = docs[0];
      if (clerkUser?.id && clerkUser.id !== canonicalId && primary.clerkProdId !== clerkUser.id) {
        await client.patch(primary._id).set({ clerkProdId: clerkUser.id }).commit().catch(() => {});
      }
      return { primary, all: docs, canonicalDocId: primary._id };
    }

    const email =
      verifiedEmail || clerkUser?.emailAddresses?.[0]?.emailAddress || "";
    const fullName = [clerkUser?.firstName, clerkUser?.lastName].filter(Boolean).join(" ").trim();
    const safeId = String(canonicalId).replace(/[^a-zA-Z0-9_-]/g, "_");
    try {
      const created = await client.createIfNotExists({
        _id: `users-${safeId}`,
        _type: "users",
        clerkId: canonicalId,
        ...(clerkUser?.id && clerkUser.id !== canonicalId ? { clerkProdId: clerkUser.id } : {}),
        email,
        ...(fullName ? { name: fullName, userName: fullName } : {}),
        ...(confirmedNewRelay ? { relayNewConfirmed: true } : {}),
        points: Number(clerkUser?.unsafeMetadata?.points || 0),
      });
      return { primary: created, all: [created], canonicalDocId: created._id };
    } catch (error) {
      // Another process may have created the deterministic document first.
      const raced = await getSanityUserDocs(client, canonicalId, { canonicalDocId });
      if (raced.length > 0) {
        return { primary: raced[0], all: raced, canonicalDocId: raced[0]._id };
      }
      throw error;
    }
  })();

  ensureUserDocInFlight.set(inFlightKey, work);
  try {
    return await work;
  } finally {
    if (ensureUserDocInFlight.get(inFlightKey) === work) {
      ensureUserDocInFlight.delete(inFlightKey);
    }
  }
}

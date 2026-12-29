type ClerkUserLike = {
  id?: string | null;
  externalId?: string | null;
  fullName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  imageUrl?: string | null;
  publicMetadata?: unknown;
  unsafeMetadata?: unknown;
  phoneNumbers?: Array<{ phoneNumber?: string | null }> | null;
};

/**
 * Returns the stable application user ID across Clerk Development and Production.
 *
 * After a Clerk-to-Clerk migration, Production issues a new `user.id` and
 * stores the original Development ID in `user.externalId`. Using `externalId`
 * first keeps every Sanity user document, order, friend request, and referral
 * link intact without breaking installed v1.0.6 clients. New Production users
 * have `externalId === null` and naturally resolve to their Production `user.id`.
 */
export function getCanonicalUserId(
  user: Pick<ClerkUserLike, "id" | "externalId" | "publicMetadata"> | null | undefined,
): string {
  const externalId = typeof user?.externalId === "string" ? user.externalId.trim() : "";
  if (externalId) return externalId;
  // Server-controlled link for recovered Apple Hide My Email accounts. The
  // client only uses this ID for UI queries; the backend verifies the link.
  const publicMetadata = (user?.publicMetadata ?? {}) as Record<string, unknown>;
  const linkedCanonicalId =
    typeof publicMetadata.canonicalUserId === "string"
      ? publicMetadata.canonicalUserId.trim()
      : "";
  if (linkedCanonicalId) return linkedCanonicalId;
  return typeof user?.id === "string" ? user.id.trim() : "";
}

/** Build Authorization headers using a Clerk session token when available. */
export async function buildClerkAuthHeaders(
  getToken?: (() => Promise<string | null>) | null,
  extra: Record<string, string> = {},
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { ...extra };
  if (!getToken) return headers;
  try {
    const token = await getToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  } catch {
    // Caller handles missing auth when required.
  }
  return headers;
}

export type ClerkProfileFields = {
  firstName: string;
  lastName: string;
  fullName: string;
  phoneNumber: string;
  address: string;
  city: string;
  postalCode: string;
  country: string;
  imageUrl: string;
};

const toText = (value: unknown): string =>
  typeof value === "string" ? value : "";

/**
 * Profile details edited in the personal-information screen are stored in Clerk's
 * unsafeMetadata, because this instance does not allow writing first/last name to
 * the user object (the API answers 422 form_param_unknown for first_name).
 *
 * Read metadata first and only fall back to the Clerk user, so every screen shows
 * what the user actually saved.
 */
export function getClerkProfileFields(
  user: ClerkUserLike | null | undefined,
): ClerkProfileFields {
  const metadata = (user?.unsafeMetadata ?? {}) as Record<string, unknown>;
  const googleProfile = (metadata.googleProfile ?? {}) as Record<string, unknown>;

  const firstName =
    toText(metadata.firstName) ||
    toText(googleProfile.givenName) ||
    toText(user?.firstName);
  const lastName =
    toText(metadata.lastName) ||
    toText(googleProfile.familyName) ||
    toText(user?.lastName);

  return {
    firstName,
    lastName,
    fullName:
      [firstName, lastName].filter(Boolean).join(" ") || toText(user?.fullName),
    phoneNumber:
      toText(metadata.phoneNumber) || toText(user?.phoneNumbers?.[0]?.phoneNumber),
    address: toText(metadata.address),
    city: toText(metadata.city),
    postalCode: toText(metadata.postalCode),
    country: toText(metadata.country),
    imageUrl: toText(metadata.imageUrl) || toText(user?.imageUrl),
  };
}

/**
 * Pure state helpers for server-verified admin access.
 *
 * The provider must keep a verified admin stable while it re-checks the
 * session in the background (foreground resume, Clerk token refresh, retry
 * timers). A UI gate must only appear before the first definitive result for
 * an identity, and a redirect must only happen for a definitive non-admin.
 */

export type AdminAccess = {
  isAdmin: boolean;
  loading: boolean;
  error: boolean;
};

export type AdminVerification = {
  /** Clerk user id this verification state belongs to. */
  userId: string | null;
  /** Last server-verified admin result for this user id. */
  isAdmin: boolean;
  /** User id that has a definitive server result (admin or not). */
  resolvedUserId: string | null;
};

export const INITIAL_ADMIN_ACCESS: AdminAccess = {
  isAdmin: false,
  loading: true,
  error: false,
};

export const INITIAL_ADMIN_VERIFICATION: AdminVerification = {
  userId: null,
  isAdmin: false,
  resolvedUserId: null,
};

/** Clear every cached result when the signed-in identity changes. */
export function resetAdminVerification(userId: string | null): AdminVerification {
  return { userId, isAdmin: false, resolvedUserId: null };
}

export function isIdentityResolved(
  verification: AdminVerification,
  userId: string,
): boolean {
  return verification.userId === userId && verification.resolvedUserId === userId;
}

export function isVerifiedAdmin(
  verification: AdminVerification,
  userId: string,
): boolean {
  return verification.userId === userId && verification.isAdmin === true;
}

/**
 * State while a verification request starts.
 *
 * A resolved identity stays exactly as it is: a background re-check must not
 * show the loading gate, unmount the screen, or drop a verified admin.
 */
export function adminAccessAtVerificationStart(
  verification: AdminVerification,
  userId: string,
): AdminAccess {
  const isAdmin = isVerifiedAdmin(verification, userId);
  if (isIdentityResolved(verification, userId)) {
    return { isAdmin, loading: false, error: false };
  }
  return { isAdmin, loading: true, error: false };
}

/** Definitive server result: grants or revokes admin for this identity. */
export function adminAccessFromServerResult(isAdmin: boolean): AdminAccess {
  return { isAdmin: isAdmin === true, loading: false, error: false };
}

export function adminAccessFromSignedOut(): AdminAccess {
  return { isAdmin: false, loading: false, error: false };
}

/**
 * Network, timeout or server error. Keep the last verified admin for this
 * identity; an unresolved identity waits instead of redirecting.
 */
export function adminAccessFromTransientError(
  verification: AdminVerification,
  userId: string,
): AdminAccess {
  const isAdmin = isVerifiedAdmin(verification, userId);
  const resolved = isIdentityResolved(verification, userId);
  return { isAdmin, loading: !resolved && !isAdmin, error: true };
}

/** Clerk returned no token yet. Keep the screen and retry shortly. */
export function adminAccessFromUnavailableAuth(
  verification: AdminVerification,
  userId: string,
  previous: AdminAccess,
): AdminAccess {
  const isAdmin = isVerifiedAdmin(verification, userId);
  const resolved = isIdentityResolved(verification, userId);
  if (resolved) {
    return { isAdmin, loading: false, error: previous.error };
  }
  return { isAdmin, loading: true, error: previous.error };
}

/** Clerk is still restoring the cached session. Never demote an admin. */
export function adminAccessWhileClerkLoads(
  verification: AdminVerification,
  userId: string | null,
  previous: AdminAccess,
): AdminAccess {
  if (userId) {
    return {
      isAdmin: isVerifiedAdmin(verification, userId),
      loading: !isIdentityResolved(verification, userId),
      error: previous.error,
    };
  }
  return {
    isAdmin: previous.isAdmin,
    loading: previous.loading,
    error: false,
  };
}

/**
 * The single redirect rule for admin-only routes. It fires only after the
 * server check has finished with a non-admin result.
 */
export function shouldRedirectFromAdminRoute(
  isAdminRoute: boolean,
  loading: boolean,
  isAdmin: boolean,
): boolean {
  return isAdminRoute && !loading && !isAdmin;
}

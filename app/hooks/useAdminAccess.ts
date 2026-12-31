import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useAuth, useUser } from "@clerk/clerk-expo";
import Constants from "expo-constants";
import { buildClerkAuthHeaders } from "@/app/utils/clerkUser";

type AdminAccess = {
  isAdmin: boolean;
  loading: boolean;
  error: boolean;
};

function getApiBaseUrl(): string {
  const extra = Constants.expoConfig?.extra as { serverUrl?: string; apiOrigin?: string } | undefined;
  return (process.env.EXPO_PUBLIC_SERVER_URL || extra?.serverUrl || extra?.apiOrigin || "").replace(/\/$/, "");
}

// Cold starts can briefly fail while Clerk restores the cached session or while
// the device network wakes up. Retry before treating the session as non-admin;
// otherwise an administrator loses the panel until the next sign-in.
const RETRY_DELAYS_MS = [400, 1200, 2500, 5000];
const REQUEST_TIMEOUT_MS = 10_000;

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number) {
  // Only transient server/network conditions keep a cached admin state.
  // Explicit authorization failures (401/403) revoke it immediately below.
  return (
    status === 408 ||
    status === 425 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  );
}

/**
 * Administrator access comes only from the server-verified session endpoint.
 * The server reads `isAdmin` from the Sanity user document managed by the
 * backend; Clerk metadata and client-supplied values are never trusted.
 */
export function useAdminAccess(): AdminAccess {
  const { isLoaded, user } = useUser();
  const { getToken, isSignedIn } = useAuth();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const userId = user?.id ?? null;
  const knownUserIdRef = useRef<string | null | undefined>(undefined);
  const [refreshTick, setRefreshTick] = useState(0);
  const [access, setAccess] = useState<AdminAccess>({
    isAdmin: false,
    loading: true,
    error: false,
  });

  useEffect(() => {
    if (knownUserIdRef.current !== userId) {
      knownUserIdRef.current = userId;
      // Clear any previous account's privilege state immediately when the
      // signed-in identity changes or signs out.
      setAccess({ isAdmin: false, loading: !isLoaded || Boolean(userId), error: false });
    }
    if (!isLoaded) return;
    if (!userId) {
      setAccess({ isAdmin: false, loading: false, error: false });
      return;
    }
    if (isSignedIn === false) {
      setAccess({ isAdmin: false, loading: false, error: false });
      return;
    }

    const baseUrl = getApiBaseUrl();
    if (!baseUrl) {
      setAccess((previous) => ({ isAdmin: previous.isAdmin, loading: false, error: true }));
      return;
    }

    let active = true;
    let controller: AbortController | null = null;

    (async () => {
      const maxAttempts = RETRY_DELAYS_MS.length + 1;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (attempt > 0) {
          await sleep(RETRY_DELAYS_MS[attempt - 1]);
        }
        if (!active) return;

        controller = new AbortController();
        const timer = setTimeout(() => controller?.abort(), REQUEST_TIMEOUT_MS);
        try {
          const headers = await buildClerkAuthHeaders(() => getTokenRef.current());
          if (!active) return;
          if (!headers.Authorization) {
            // The cached Clerk token is still hydrating. Retry instead of
            // reporting a permanent non-admin result.
            continue;
          }
          const response = await fetch(`${baseUrl}/api/auth/session`, {
            method: "GET",
            headers,
            signal: controller.signal,
          });
          if (!active) return;
          if (response.status === 401 || response.status === 403) {
            // The server explicitly rejected this session or its privilege.
            // Revoke any cached admin state at once; never keep it alive.
            setAccess({ isAdmin: false, loading: false, error: false });
            return;
          }
          if (!response.ok) {
            if (isRetryableStatus(response.status)) {
              if (attempt < maxAttempts - 1) continue;
              setAccess((previous) => ({
                isAdmin: previous.isAdmin,
                loading: false,
                error: true,
              }));
              return;
            }
            // Other explicit 4xx responses are not transient. Do not keep a
            // cached privilege state after an explicit denial.
            setAccess({ isAdmin: false, loading: false, error: false });
            return;
          }
          const payload = (await response.json().catch(() => ({}))) as { isAdmin?: boolean };
          if (!active) return;
          setAccess({ isAdmin: payload?.isAdmin === true, loading: false, error: false });
          return;
        } catch (error) {
          if (!active) return;
          if (attempt < maxAttempts - 1) {
            continue;
          }
          console.warn("Could not verify admin access:", error);
          // Network errors and timeouts are transient. Keep a previously
          // verified privilege state for the same identity only in this case.
          setAccess((previous) => ({ isAdmin: previous.isAdmin, loading: false, error: true }));
          return;
        } finally {
          clearTimeout(timer);
        }
      }

      if (!active) return;
      console.warn("Could not verify admin access after retries");
      setAccess((previous) => ({ isAdmin: previous.isAdmin, loading: false, error: true }));
    })();

    return () => {
      active = false;
      controller?.abort();
    };
  }, [isLoaded, userId, isSignedIn, refreshTick]);

  // Re-verify when the app returns to the foreground; a transient cold-start
  // failure is repaired without requiring a sign-out/sign-in cycle.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && userId) {
        setRefreshTick((current) => current + 1);
      }
    });
    return () => subscription.remove();
  }, [userId]);

  return access;
}

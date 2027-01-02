import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import { useAuth, useUser } from "@clerk/clerk-expo";
import Constants from "expo-constants";
import { buildClerkAuthHeaders } from "@/app/utils/clerkUser";
import {
  INITIAL_ADMIN_ACCESS,
  INITIAL_ADMIN_VERIFICATION,
  adminAccessAtVerificationStart,
  adminAccessFromServerResult,
  adminAccessFromSignedOut,
  adminAccessFromTransientError,
  adminAccessFromUnavailableAuth,
  adminAccessWhileClerkLoads,
  resetAdminVerification,
  type AdminAccess,
  type AdminVerification,
} from "@/app/utils/adminAccessState";

export type { AdminAccess };

type AdminAccessContextValue = AdminAccess & {
  refresh: () => void;
};

const AdminAccessContext = createContext<AdminAccessContextValue | null>(null);

function getApiBaseUrl(): string {
  const extra = Constants.expoConfig?.extra as { serverUrl?: string; apiOrigin?: string } | undefined;
  return (process.env.EXPO_PUBLIC_SERVER_URL || extra?.serverUrl || extra?.apiOrigin || "").replace(/\/$/, "");
}

const REQUEST_TIMEOUT_MS = 10_000;
const TOKEN_WAIT_MS = 200;
const MAX_TOKEN_WAITS = 25;

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number) {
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

export function AdminAccessProvider({ children }: { children: React.ReactNode }) {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { user } = useUser();
  const userId = user?.id ?? null;

  // Read live Clerk values from verify() without changing verify's identity.
  // A changing callback used to re-run the identity reset effect on ordinary
  // Clerk updates, which briefly reported "non-admin" and redirected.
  const authRef = useRef({ isLoaded, isSignedIn, userId, getToken });
  authRef.current = { isLoaded, isSignedIn, userId, getToken };

  const [access, setAccess] = useState<AdminAccess>(INITIAL_ADMIN_ACCESS);
  const verificationRef = useRef<AdminVerification>(INITIAL_ADMIN_VERIFICATION);
  const inFlightRef = useRef<{ userId: string; promise: Promise<void> } | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const verifyRef = useRef<() => Promise<void>>(async () => {});

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const scheduleRetry = useCallback((delay: number) => {
    clearRetryTimer();
    retryTimerRef.current = setTimeout(() => {
      void verifyRef.current();
    }, delay);
  }, [clearRetryTimer]);

  const verify = useCallback(async () => {
    if (!mountedRef.current) return;

    const auth = authRef.current;
    const currentUserId = auth.userId;

    // Clerk has not finished restoring the session yet. Keep a verified admin
    // as is; the [isLoaded, isSignedIn] effect re-runs verify when ready.
    if (!auth.isLoaded || auth.isSignedIn === undefined) {
      setAccess((previous) =>
        adminAccessWhileClerkLoads(verificationRef.current, currentUserId, previous),
      );
      return;
    }

    if (!currentUserId) {
      if (auth.isSignedIn === true) {
        // Signed in, but the user object is not ready yet. Hold in place.
        setAccess((previous) =>
          previous.isAdmin ? previous : { ...previous, loading: true, error: false },
        );
        scheduleRetry(250);
        return;
      }
      clearRetryTimer();
      verificationRef.current = { userId: null, isAdmin: false, resolvedUserId: null };
      setAccess(adminAccessFromSignedOut());
      return;
    }

    if (auth.isSignedIn === false) {
      clearRetryTimer();
      verificationRef.current = {
        userId: currentUserId,
        isAdmin: false,
        resolvedUserId: currentUserId,
      };
      setAccess(adminAccessFromSignedOut());
      return;
    }

    if (inFlightRef.current?.userId === currentUserId) {
      return inFlightRef.current.promise;
    }

    // A resolved identity keeps its current screen state (no loading gate).
    setAccess(adminAccessAtVerificationStart(verificationRef.current, currentUserId));

    const work = (async () => {
      const isCurrentIdentity = () =>
        mountedRef.current && authRef.current.userId === currentUserId;

      try {
        let headers: Record<string, string> = {};
        for (let attempt = 0; attempt < MAX_TOKEN_WAITS; attempt += 1) {
          if (!isCurrentIdentity()) return;
          headers = await buildClerkAuthHeaders(() => authRef.current.getToken());
          if (headers.Authorization) break;
          await sleep(TOKEN_WAIT_MS);
        }

        if (!isCurrentIdentity()) return;

        if (!headers.Authorization) {
          // Clerk is still restoring the cached session. Keep the last
          // verified admin state and retry instead of reporting non-admin.
          setAccess((previous) =>
            adminAccessFromUnavailableAuth(verificationRef.current, currentUserId, previous),
          );
          scheduleRetry(500);
          return;
        }

        const baseUrl = getApiBaseUrl();
        if (!baseUrl) {
          setAccess((previous) =>
            adminAccessFromTransientError(verificationRef.current, currentUserId),
          );
          scheduleRetry(3000);
          return;
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

        try {
          const response = await fetch(`${baseUrl}/api/auth/session`, {
            method: "GET",
            headers,
            signal: controller.signal,
          });

          if (!isCurrentIdentity()) return;

          if (response.status === 401 || response.status === 403) {
            verificationRef.current = {
              userId: currentUserId,
              isAdmin: false,
              resolvedUserId: currentUserId,
            };
            setAccess(adminAccessFromServerResult(false));
            clearRetryTimer();
            return;
          }

          if (!response.ok) {
            if (isRetryableStatus(response.status)) {
              setAccess((previous) =>
                adminAccessFromTransientError(verificationRef.current, currentUserId),
              );
              scheduleRetry(3000);
              return;
            }
            verificationRef.current = {
              userId: currentUserId,
              isAdmin: false,
              resolvedUserId: currentUserId,
            };
            setAccess(adminAccessFromServerResult(false));
            clearRetryTimer();
            return;
          }

          const payload = (await response.json().catch(() => ({}))) as { isAdmin?: boolean };
          if (!isCurrentIdentity()) return;

          const isAdmin = payload?.isAdmin === true;
          verificationRef.current = {
            userId: currentUserId,
            isAdmin,
            resolvedUserId: currentUserId,
          };
          setAccess(adminAccessFromServerResult(isAdmin));
          clearRetryTimer();
        } finally {
          clearTimeout(timer);
        }
      } catch (error) {
        if (!isCurrentIdentity()) return;
        console.warn("Could not verify admin access:", error);
        setAccess((previous) =>
          adminAccessFromTransientError(verificationRef.current, currentUserId),
        );
        scheduleRetry(3000);
      }
    })();

    inFlightRef.current = { userId: currentUserId, promise: work };
    try {
      await work;
    } finally {
      if (inFlightRef.current?.promise === work) inFlightRef.current = null;
    }
  }, [clearRetryTimer, scheduleRetry]);

  useEffect(() => {
    verifyRef.current = verify;
  }, [verify]);

  useEffect(() => {
    mountedRef.current = true;
    void verify();
    return () => {
      mountedRef.current = false;
      clearRetryTimer();
    };
  }, [verify, clearRetryTimer]);

  // Reset and re-verify only when the signed-in identity changes. Ordinary
  // Clerk updates (token refresh, foreground resume) re-verify in place.
  useEffect(() => {
    clearRetryTimer();
    verificationRef.current = resetAdminVerification(userId);
    if (!userId) {
      setAccess(adminAccessFromSignedOut());
      return;
    }
    setAccess({ isAdmin: false, loading: true, error: false });
    void verify();
  }, [userId, verify, clearRetryTimer]);

  // Re-run the check when Clerk finishes loading or the signed-in state flips.
  useEffect(() => {
    if (!isLoaded) return;
    void verifyRef.current();
  }, [isLoaded, isSignedIn]);

  // Re-verify on foreground without showing a gate or dropping admin access.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && authRef.current.userId) {
        void verifyRef.current();
      }
    });
    return () => subscription.remove();
  }, []);

  const refresh = useCallback(() => {
    void verifyRef.current();
  }, []);

  const value = useMemo<AdminAccessContextValue>(
    () => ({ ...access, refresh }),
    [access, refresh],
  );

  return <AdminAccessContext.Provider value={value}>{children}</AdminAccessContext.Provider>;
}

export function useAdminAccess(): AdminAccess {
  const context = useContext(AdminAccessContext);
  if (!context) {
    return { isAdmin: false, loading: true, error: false };
  }
  const { refresh: _refresh, ...access } = context;
  return access;
}

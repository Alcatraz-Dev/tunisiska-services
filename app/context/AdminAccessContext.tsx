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

export type AdminAccess = {
  isAdmin: boolean;
  loading: boolean;
  error: boolean;
};

type AdminAccessContextValue = AdminAccess & {
  refresh: () => void;
};

const AdminAccessContext = createContext<AdminAccessContextValue | null>(null);

function getApiBaseUrl(): string {
  const extra = Constants.expoConfig?.extra as { serverUrl?: string; apiOrigin?: string } | undefined;
  return (process.env.EXPO_PUBLIC_SERVER_URL || extra?.serverUrl || extra?.apiOrigin || "").replace(/\/$/, "");
}

const RETRY_DELAYS_MS = [300, 800, 1800, 3500, 7000];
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
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  const userId = user?.id ?? null;
  const userIdRef = useRef<string | null>(userId);
  userIdRef.current = userId;

  const [access, setAccess] = useState<AdminAccess>({
    isAdmin: false,
    loading: true,
    error: false,
  });

  const verifiedRef = useRef<{ userId: string | null; isAdmin: boolean }>({
    userId: null,
    isAdmin: false,
  });
  const inFlightRef = useRef<Promise<void> | null>(null);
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

    if (!isLoaded) {
      setAccess((previous) => ({ ...previous, loading: true }));
      return;
    }

    const currentUserId = userIdRef.current;

    if (!currentUserId) {
      clearRetryTimer();
      verifiedRef.current = { userId: null, isAdmin: false };
      setAccess({ isAdmin: false, loading: false, error: false });
      return;
    }

    if (isSignedIn === false) {
      clearRetryTimer();
      verifiedRef.current = { userId: currentUserId, isAdmin: false };
      setAccess({ isAdmin: false, loading: false, error: false });
      return;
    }

    if (inFlightRef.current) return inFlightRef.current;

    const keepVerifiedAdmin =
      verifiedRef.current.userId === currentUserId && verifiedRef.current.isAdmin;

    setAccess((previous) => ({
      isAdmin: keepVerifiedAdmin || previous.isAdmin,
      loading: true,
      error: false,
    }));

    const work = (async () => {
      try {
        let headers: Record<string, string> = {};
        for (let attempt = 0; attempt < MAX_TOKEN_WAITS; attempt += 1) {
          if (!mountedRef.current) return;
          headers = await buildClerkAuthHeaders(() => getTokenRef.current());
          if (headers.Authorization) break;
          await sleep(TOKEN_WAIT_MS);
        }

        if (!mountedRef.current) return;

        if (!headers.Authorization) {
          // Clerk is still restoring the cached session. Keep any verified
          // admin state and retry shortly instead of reporting non-admin.
          setAccess((previous) => ({
            isAdmin: verifiedRef.current.userId === currentUserId ? verifiedRef.current.isAdmin : previous.isAdmin,
            loading: true,
            error: false,
          }));
          scheduleRetry(500);
          return;
        }

        const baseUrl = getApiBaseUrl();
        if (!baseUrl) {
          setAccess((previous) => ({ ...previous, loading: false, error: true }));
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

          if (!mountedRef.current) return;

          if (response.status === 401 || response.status === 403) {
            verifiedRef.current = { userId: currentUserId, isAdmin: false };
            setAccess({ isAdmin: false, loading: false, error: false });
            clearRetryTimer();
            return;
          }

          if (!response.ok) {
            if (isRetryableStatus(response.status)) {
              setAccess((previous) => ({
                isAdmin: verifiedRef.current.userId === currentUserId ? verifiedRef.current.isAdmin : previous.isAdmin,
                loading: false,
                error: true,
              }));
              scheduleRetry(3000);
              return;
            }
            verifiedRef.current = { userId: currentUserId, isAdmin: false };
            setAccess({ isAdmin: false, loading: false, error: false });
            clearRetryTimer();
            return;
          }

          const payload = (await response.json().catch(() => ({}))) as { isAdmin?: boolean };
          if (!mountedRef.current) return;

          const isAdmin = payload?.isAdmin === true;
          verifiedRef.current = { userId: currentUserId, isAdmin };
          setAccess({ isAdmin, loading: false, error: false });
          clearRetryTimer();
        } finally {
          clearTimeout(timer);
        }
      } catch (error) {
        if (!mountedRef.current) return;
        console.warn("Could not verify admin access:", error);
        setAccess((previous) => ({
          isAdmin: verifiedRef.current.userId === currentUserId ? verifiedRef.current.isAdmin : previous.isAdmin,
          loading: false,
          error: true,
        }));
        scheduleRetry(3000);
      }
    })();

    inFlightRef.current = work;
    try {
      await work;
    } finally {
      if (inFlightRef.current === work) inFlightRef.current = null;
    }
  }, [isLoaded, isSignedIn, clearRetryTimer, scheduleRetry]);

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
  }, [verify]);

  // Reset and re-verify whenever the signed-in identity changes.
  useEffect(() => {
    clearRetryTimer();
    verifiedRef.current = { userId, isAdmin: false };
    setAccess({ isAdmin: false, loading: Boolean(userId), error: false });
    if (userId) void verify();
  }, [userId, verify, clearRetryTimer]);

  // Re-verify on foreground. Cold starts do not emit an AppState "change"
  // event, so verify() is also called on mount above.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && userIdRef.current) {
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

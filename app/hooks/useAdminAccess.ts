import { useEffect, useRef, useState } from "react";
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

/**
 * Administrator access comes only from the server-verified session endpoint.
 * The server reads `isAdmin` from the Sanity user document managed by the
 * backend; Clerk metadata and client-supplied values are never trusted.
 */
export function useAdminAccess(): AdminAccess {
  const { isLoaded, user } = useUser();
  const { getToken } = useAuth();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const userId = user?.id ?? null;
  const [access, setAccess] = useState<AdminAccess>({
    isAdmin: false,
    loading: true,
    error: false,
  });

  useEffect(() => {
    let active = true;
    // Clear any previous account's privilege state immediately when the
    // signed-in identity changes or signs out.
    setAccess({ isAdmin: false, loading: isLoaded && Boolean(userId), error: false });
    if (!isLoaded) return () => { active = false; };
    if (!userId) {
      setAccess({ isAdmin: false, loading: false, error: false });
      return () => { active = false; };
    }

    const baseUrl = getApiBaseUrl();
    if (!baseUrl) {
      setAccess({ isAdmin: false, loading: false, error: true });
      return () => { active = false; };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    (async () => {
      try {
        const headers = await buildClerkAuthHeaders(() => getTokenRef.current());
        if (!headers.Authorization) {
          if (active) setAccess({ isAdmin: false, loading: false, error: false });
          return;
        }
        const response = await fetch(`${baseUrl}/api/auth/session`, {
          method: "GET",
          headers,
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`Session check failed (${response.status})`);
        const payload = (await response.json().catch(() => ({}))) as { isAdmin?: boolean };
        if (active) setAccess({ isAdmin: payload?.isAdmin === true, loading: false, error: false });
      } catch (error) {
        console.warn("Could not verify admin access:", error);
        if (active) setAccess({ isAdmin: false, loading: false, error: true });
      } finally {
        clearTimeout(timer);
      }
    })();

    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [isLoaded, userId]);

  return access;
}

import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useAuth, useUser } from "@clerk/clerk-expo";
import { pointsApi } from "@/app/services/pointsApi";
import { getCanonicalUserId } from "@/app/utils/clerkUser";

/**
 * Authoritative wallet balance from the server.
 *
 * Booking screens must not read Clerk metadata points: that value can be stale
 * and differs from the Sanity-backed wallet used for validation.
 */
export function useWalletBalance() {
  const { user } = useUser();
  const { getToken } = useAuth();
  const canonicalId = getCanonicalUserId(user);
  const [points, setPoints] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const requestId = useRef(0);
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  const refresh = useCallback(async () => {
    if (!canonicalId) {
      setLoaded(false);
      return null;
    }
    const currentRequest = ++requestId.current;
    try {
      const snapshot = await pointsApi.getWallet(getTokenRef.current);
      if (currentRequest === requestId.current) {
        setPoints(typeof snapshot.points === "number" ? snapshot.points : 0);
        setLoaded(true);
        setError(false);
      }
      return snapshot;
    } catch (err) {
      console.warn("Could not load authoritative wallet balance:", err);
      if (currentRequest === requestId.current) {
        setLoaded(true);
        setError(true);
      }
      return null;
    }
  }, [canonicalId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => subscription.remove();
  }, [refresh]);

  return { points, loaded, error, refresh, setPoints };
}

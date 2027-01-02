import Constants from "expo-constants";
import { buildClerkAuthHeaders } from "@/app/utils/clerkUser";

type GetTokenFn = () => Promise<string | null>;

function getApiBaseUrl(): string {
  const extra = Constants.expoConfig?.extra as { serverUrl?: string; apiOrigin?: string } | undefined;
  return (process.env.EXPO_PUBLIC_SERVER_URL || extra?.serverUrl || extra?.apiOrigin || "").replace(/\/$/, "");
}

/**
 * Ask the backend to create (or return) the Sanity profile for the signed-in
 * Clerk user. The server derives the canonical user ID from the verified
 * session token and the operation is idempotent, so this is safe to call after
 * email registration and on app start for every signed-in user.
 */
export async function ensureServerUserProfile(
  getToken: GetTokenFn,
  options?: { newRelayAccount?: boolean },
) {
  const baseUrl = getApiBaseUrl();
  if (!baseUrl) {
    console.warn("Profile bootstrap skipped: no server URL configured");
    return { success: false, error: "no server URL" } as const;
  }

  const headers = await buildClerkAuthHeaders(getToken, {
    "Content-Type": "application/json",
  });
  if (!headers.Authorization) {
    return { success: false, error: "no session token" } as const;
  }

  const response = await fetch(`${baseUrl}/api/users/ensure`, {
    method: "POST",
    headers,
    body: JSON.stringify(options?.newRelayAccount ? { newRelayAccount: true } : {}),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload?.error || `Profile bootstrap failed (${response.status})`) as Error & {
      status?: number;
      code?: string;
    };
    error.status = response.status;
    error.code = payload?.code;
    throw error;
  }
  return payload;
}

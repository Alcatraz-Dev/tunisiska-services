import Constants from "expo-constants";
import { buildClerkAuthHeaders } from "@/app/utils/clerkUser";

type GetTokenFn = () => Promise<string | null>;

function getApiBaseUrl(): string {
  const extra = Constants.expoConfig?.extra as { serverUrl?: string; apiOrigin?: string } | undefined;
  return (process.env.EXPO_PUBLIC_SERVER_URL || extra?.serverUrl || extra?.apiOrigin || "").replace(/\/$/, "");
}

export type RecoveryApiError = Error & { status?: number; code?: string };

const REQUEST_TIMEOUT_MS = 15_000;

async function requestRecovery<T>(
  path: string,
  getToken: GetTokenFn,
  options: { method: "GET" | "POST"; body?: Record<string, unknown> },
): Promise<T> {
  const baseUrl = getApiBaseUrl();
  if (!baseUrl) {
    const error = new Error("Server URL is not configured") as RecoveryApiError;
    error.code = "config";
    throw error;
  }
  const headers = await buildClerkAuthHeaders(getToken, {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
  });
  if (!headers.Authorization) {
    const error = new Error("Sign in first") as RecoveryApiError;
    error.status = 401;
    error.code = "unauthenticated";
    throw error;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: options.method,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
  } catch (caught) {
    const aborted = (caught as { name?: string })?.name === "AbortError";
    const error = new Error(
      aborted ? "The request timed out. Check your connection and try again." : "Could not reach the server.",
    ) as RecoveryApiError;
    error.code = aborted ? "timeout" : "network";
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload?.error || `Request failed (${response.status})`) as RecoveryApiError;
    error.status = response.status;
    error.code = payload?.code;
    throw error;
  }
  return payload as T;
}

export type RecoveryStatus = {
  success: boolean;
  instance: "development" | "production";
  clerkUserId: string;
  canonicalUserId: string;
  linked: boolean;
  identityStatus?: string;
  recoveryAvailable?: boolean;
};

export async function getRecoveryStatus(getToken: GetTokenFn) {
  return requestRecovery<RecoveryStatus>("/api/recovery/status", getToken, { method: "GET" });
}

export async function issueRecoveryCode(getToken: GetTokenFn) {
  return requestRecovery<{ success: boolean; code: string; expiresAt: string }>(
    "/api/recovery/code/issue",
    getToken,
    { method: "POST", body: {} },
  );
}

export async function claimRecoveryCode(getToken: GetTokenFn, code: string) {
  return requestRecovery<{ success: boolean; canonicalUserId: string; metadataSynced: boolean }>(
    "/api/recovery/code/claim",
    getToken,
    { method: "POST", body: { code } },
  );
}

export async function startLegacyVerification(getToken: GetTokenFn) {
  return requestRecovery<{ success: boolean; legacyUrl: string; expiresAt: string }>(
    "/api/recovery/legacy/start",
    getToken,
    { method: "POST", body: {} },
  );
}

export async function completeLegacyVerification(getToken: GetTokenFn, completionCode: string) {
  return requestRecovery<{ success: boolean; canonicalUserId: string; metadataSynced: boolean }>(
    "/api/recovery/legacy/complete",
    getToken,
    { method: "POST", body: { completionCode } },
  );
}

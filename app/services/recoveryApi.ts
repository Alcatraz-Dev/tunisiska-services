import Constants from "expo-constants";
import { buildClerkAuthHeaders } from "@/app/utils/clerkUser";

type GetTokenFn = () => Promise<string | null>;

function getApiBaseUrl(): string {
  const extra = Constants.expoConfig?.extra as { serverUrl?: string; apiOrigin?: string } | undefined;
  return (process.env.EXPO_PUBLIC_SERVER_URL || extra?.serverUrl || extra?.apiOrigin || "").replace(/\/$/, "");
}

export type RecoveryApiError = Error & { status?: number; code?: string };

async function requestRecovery<T>(
  path: string,
  getToken: GetTokenFn,
  options: { method: "GET" | "POST"; body?: Record<string, unknown> },
): Promise<T> {
  const baseUrl = getApiBaseUrl();
  if (!baseUrl) throw new Error("Server URL is not configured");
  const headers = await buildClerkAuthHeaders(getToken, {
    ...(options.body ? { "Content-Type": "application/json" } : {}),
  });
  if (!headers.Authorization) throw new Error("Sign in first");
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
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

import { getRecoveryStatus, type RecoveryStatus } from "@/app/services/recoveryApi";

const CACHE_TTL_MS = 30_000;
const TOKEN_WAIT_MS = 200;
const MAX_TOKEN_WAITS = 25;
const RETRY_DELAYS_MS = [300, 800, 1800, 3500];

type CacheEntry = { status: RecoveryStatus; loadedAt: number };

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<RecoveryStatus>>();

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function isRetryableRecoveryError(error: unknown) {
  const apiError = error as { code?: string; status?: number };
  if (
    apiError?.code === "unauthenticated" ||
    apiError?.code === "network" ||
    apiError?.code === "timeout"
  ) {
    return true;
  }
  const status = apiError?.status;
  return (
    typeof status === "number" &&
    (status === 401 || status === 408 || status === 425 || status === 429 || status >= 500)
  );
}

export function getCachedRecoveryStatus(userId: string | null): RecoveryStatus | null {
  if (!userId) return null;
  const entry = cache.get(userId);
  if (!entry) return null;
  if (Date.now() - entry.loadedAt > CACHE_TTL_MS) return null;
  return entry.status;
}

export async function loadRecoveryStatus(
  userId: string | null,
  getToken: () => Promise<string | null>,
  options?: { force?: boolean },
): Promise<RecoveryStatus> {
  if (!userId) {
    throw new Error("Sign in first");
  }

  const force = options?.force === true;
  const cached = cache.get(userId);
  if (!force && cached && Date.now() - cached.loadedAt <= CACHE_TTL_MS) {
    return cached.status;
  }

  const existing = inFlight.get(userId);
  if (existing) return existing;

  const work = (async () => {
    let lastError: unknown = null;
    const maxAttempts = RETRY_DELAYS_MS.length + 1;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (attempt > 0) await sleep(RETRY_DELAYS_MS[attempt - 1]);

      // Wait briefly for Clerk to restore a cached session token.
      let tokenReady = false;
      for (let wait = 0; wait < MAX_TOKEN_WAITS; wait += 1) {
        const token = await getToken().catch(() => null);
        if (token) {
          tokenReady = true;
          break;
        }
        await sleep(TOKEN_WAIT_MS);
      }

      if (!tokenReady) {
        lastError = new Error("Sign in first");
        (lastError as { code?: string; status?: number }).code = "unauthenticated";
        (lastError as { code?: string; status?: number }).status = 401;
        if (attempt < maxAttempts - 1) continue;
        throw lastError;
      }

      try {
        const status = await getRecoveryStatus(getToken);
        cache.set(userId, { status, loadedAt: Date.now() });
        return status;
      } catch (error) {
        lastError = error;
        if (isRetryableRecoveryError(error) && attempt < maxAttempts - 1) continue;
        throw error;
      }
    }

    throw lastError ?? new Error("Could not load recovery status");
  })();

  inFlight.set(userId, work);
  try {
    return await work;
  } finally {
    if (inFlight.get(userId) === work) inFlight.delete(userId);
  }
}

export function clearRecoveryStatusCache(userId?: string | null) {
  if (userId) cache.delete(userId);
  else cache.clear();
}

import { buildClerkAuthHeaders } from "@/app/utils/clerkUser";
import { getServerURL } from "@/app/config/stripe";

export type WalletTransaction = {
  id: string;
  type: "earned" | "spent" | "withdrawn";
  points: number;
  description: string;
  date: string;
  refundOf?: string;
};

export class PointsApiError extends Error {
  status: number;
  code?: string;
  points?: number;
  requiredPoints?: number;
  expectedPoints?: number;

  constructor(
    message: string,
    status: number,
    payload: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "PointsApiError";
    this.status = status;
    this.code = typeof payload.code === "string" ? payload.code : undefined;
    this.points = typeof payload.points === "number" ? payload.points : undefined;
    this.requiredPoints =
      typeof payload.requiredPoints === "number" ? payload.requiredPoints : undefined;
    this.expectedPoints =
      typeof payload.expectedPoints === "number" ? payload.expectedPoints : undefined;
  }
}

export type SpendPointsOptions = {
  idempotencyKey?: string;
  amountSek?: number;
  mode?: "full" | "partial";
  quoteId?: string;
  service?: string;
  bookingParams?: TaxiQuoteInput;
};

export type BookingQuote = {
  quoteId: string;
  service: "taxi";
  amountSek: number;
  pointsRequired: number;
  bookingParamsHash: string;
  currency: "SEK";
  expiresAt: string;
};

export type TaxiQuoteInput = {
  service: "taxi";
  scheduledDateTime: string;
  timezoneOffsetMinutes: number;
  isRoundTrip: boolean;
  passengers: number;
};

export type RefundPointsOptions = {
  idempotencyKey?: string;
  originalTransactionId?: string;
};

export type WalletReferral = {
  id: string;
  clerkId: string;
  name: string;
  joinedAt: string;
  status: "pending" | "completed" | "active";
  pointsEarned: number;
};

export type WalletSnapshot = {
  canonicalUserId: string;
  points: number;
  transactions: WalletTransaction[];
  streak: number;
  lastRewardDate: string | null;
  referralCode: string;
  referralBy: string | null;
  referrals: WalletReferral[];
};

type GetTokenFn = () => Promise<string | null>;

async function fetchWithTimeout(
  input: string,
  init: RequestInit,
  timeoutMs = 15000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function authedPost<T>(
  path: string,
  getToken: GetTokenFn,
  body: Record<string, unknown> = {},
): Promise<T> {
  const baseUrl = getServerURL().replace(/\/$/, "");
  const headers = await buildClerkAuthHeaders(getToken, {
    "Content-Type": "application/json",
  });
  const response = await fetchWithTimeout(`${baseUrl}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new PointsApiError(
      payload?.error || `Request failed (${response.status})`,
      response.status,
      payload,
    );
  }
  return payload as T;
}

async function authedGet<T>(path: string, getToken: GetTokenFn): Promise<T> {
  const baseUrl = getServerURL().replace(/\/$/, "");
  const headers = await buildClerkAuthHeaders(getToken);
  const response = await fetchWithTimeout(`${baseUrl}${path}`, {
    method: "GET",
    headers,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new PointsApiError(
      payload?.error || `Request failed (${response.status})`,
      response.status,
      payload,
    );
  }
  return payload as T;
}

export const pointsApi = {
  getWallet(getToken: GetTokenFn) {
    return authedGet<WalletSnapshot>("/api/wallet", getToken);
  },
  getBookingQuote(getToken: GetTokenFn, input: TaxiQuoteInput) {
    return authedPost<BookingQuote>("/api/booking/quote", getToken, input);
  },
  claimDailyReward(getToken: GetTokenFn) {
    return authedPost<{
      points: number;
      rewardPoints: number;
      streak: number;
      lastRewardDate: string;
      transaction: WalletTransaction;
      transactions: WalletTransaction[];
    }>("/api/wallet/daily-reward", getToken);
  },
  transferPoints(getToken: GetTokenFn, recipientId: string, amount: number) {
    return authedPost<{
      success: boolean;
      senderPoints: number;
      recipientPoints: number;
      transaction: WalletTransaction;
    }>("/api/wallet/transfer", getToken, { recipientId, amount });
  },
  spendPoints(
    getToken: GetTokenFn,
    pointsToUse: number,
    description: string,
    options: SpendPointsOptions = {},
  ) {
    return authedPost<{
      success: boolean;
      alreadyProcessed?: boolean;
      points: number;
      transaction: WalletTransaction;
    }>("/api/wallet/spend", getToken, {
      pointsToUse,
      description,
      ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
      ...(typeof options.amountSek === "number" ? { amountSek: options.amountSek } : {}),
      ...(options.mode ? { mode: options.mode } : {}),
      ...(options.quoteId ? { quoteId: options.quoteId } : {}),
      ...(options.service ? { service: options.service } : {}),
      ...(options.bookingParams ? { bookingParams: options.bookingParams } : {}),
    });
  },
  refundPoints(
    getToken: GetTokenFn,
    pointsToRefund: number,
    description: string,
    options: RefundPointsOptions = {},
  ) {
    return authedPost<{
      success: boolean;
      alreadyProcessed?: boolean;
      points: number;
      transaction: WalletTransaction;
    }>("/api/wallet/refund", getToken, {
      pointsToRefund,
      description,
      ...(options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
      ...(options.originalTransactionId
        ? { originalTransactionId: options.originalTransactionId }
        : {}),
    });
  },
  confirmStripePurchase(
    getToken: GetTokenFn,
    params: { sessionId?: string; paymentIntentId?: string },
  ) {
    return authedPost<{
      success: boolean;
      alreadyCredited?: boolean;
      points: number;
      creditedPoints: number;
      transactions: WalletTransaction[];
    }>("/api/wallet/confirm-stripe-purchase", getToken, params);
  },
  applyReferralCode(getToken: GetTokenFn, code: string) {
    return authedPost<{
      success: boolean;
      points: number;
      referralBonus: number;
      referrerName: string;
      referrerClerkId: string;
      referral: WalletReferral;
      transactions: WalletTransaction[];
    }>("/api/referrals/apply", getToken, { code });
  },
};

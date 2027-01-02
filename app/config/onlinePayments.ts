// Online card payments and paid wallet top-ups are disabled for the current
// release. Cash booking and points-only payment stay available. Keep the
// existing Stripe code in place; set EXPO_PUBLIC_ONLINE_PAYMENTS_ENABLED=true
// only in a separately approved release after the client's Stripe account is
// ready to be used again.
export const ONLINE_PAYMENTS_ENABLED =
  process.env.EXPO_PUBLIC_ONLINE_PAYMENTS_ENABLED === "true";

export const ONLINE_PAYMENTS_UNAVAILABLE_MESSAGE =
  "Online payments are temporarily unavailable. Please pay in cash or use points.";

export const WALLET_TOPUP_UNAVAILABLE_MESSAGE =
  "Buying points online is temporarily unavailable. You can still earn and use points.";

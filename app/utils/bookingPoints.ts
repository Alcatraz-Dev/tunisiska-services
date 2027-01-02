/**
 * Single source of truth for points booking math on the client.
 *
 * Business rule: 10 points = 1 SEK. "Points (prepaid)" pays the full booking
 * price with points. Partial points input is only for the "combined" method.
 */
export const POINTS_PER_SEK = 10;

/** Points required to pay `amountSek` in full. */
export function pointsForSek(amountSek: number): number {
  const amount = Number(amountSek);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round(amount * POINTS_PER_SEK);
}

/** SEK value of a points amount. */
export function sekForPoints(points: number): number {
  const value = Number(points);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value / POINTS_PER_SEK;
}

/** Maximum points allowed for a combined card + points payment. */
export function maxCombinedPoints(amountSek: number, availablePoints: number): number {
  const amount = Number.isFinite(Number(amountSek)) && amountSek > 0 ? Number(amountSek) : 0;
  const available = Number.isFinite(Number(availablePoints)) && availablePoints > 0 ? Number(availablePoints) : 0;
  const cap = Math.round(Math.min(amount * 0.5, 100) * POINTS_PER_SEK);
  return Math.max(0, Math.min(Math.floor(available), cap));
}

/** Clamp combined points input to a safe integer within the allowed cap. */
export function clampCombinedPoints(points: number, amountSek: number, availablePoints: number): number {
  const value = Number.isFinite(Number(points)) ? Math.floor(Number(points)) : 0;
  return Math.max(0, Math.min(value, maxCombinedPoints(amountSek, availablePoints)));
}

/**
 * Amount shown as the booking total and sent to payment/order storage.
 * Only combined payments discount the SEK total. Points-only pays the full
 * price in points; cash and card pay the full SEK price.
 */
export function getBookingDisplayTotal(
  paymentMethod: "cash" | "stripe" | "points" | "combined",
  amountSek: number,
  combinedPoints = 0,
): number {
  const amount = Number.isFinite(Number(amountSek)) ? Math.max(0, Number(amountSek)) : 0;
  if (paymentMethod === "combined") {
    return Math.max(0, Math.round(amount - sekForPoints(combinedPoints)));
  }
  return Math.round(amount);
}

/** Points recorded on the order for the selected payment method. */
export function getPointsUsedForPayment(
  paymentMethod: "cash" | "stripe" | "points" | "combined",
  amountSek: number,
  combinedPoints = 0,
): number {
  if (paymentMethod === "points") return pointsForSek(amountSek);
  if (paymentMethod === "combined") return Math.max(0, Math.floor(Number(combinedPoints) || 0));
  return 0;
}

/** Build a unique idempotency key for one payment/refund attempt. */
export function createBookingIdempotencyKey(prefix: string): string {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_.:-]/g, "").slice(0, 32) || "booking";
  return `${safePrefix}_${random}`.slice(0, 120);
}

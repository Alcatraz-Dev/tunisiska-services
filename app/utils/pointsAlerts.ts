import { translateNow } from "@/app/hooks/useTranslation";
import { showAlert } from "@/app/utils/showAlert";

/** Show the balance error without an unavailable online top-up action. */
export function showInsufficientPointsAlert(
  have: number,
  need: number,
  language: string,
): void {
  showAlert(
    translateNow("Not enough points", language),
    translateNow(
      "You have {have} points but need {need} points for this payment.",
      language,
    )
      .replace("{have}", String(have))
      .replace("{need}", String(need)),
  );
}

/**
 * Preserve the real points error. Returns true when an alert was already shown
 * so the caller must not overwrite it with a generic "Payment failed" alert.
 */
export function showPointsPaymentError(
  error: any,
  language: string,
  fallbackRequiredPoints?: number,
): boolean {
  const message = String(error?.message || "");
  const isInsufficient =
    error?.code === "INSUFFICIENT_POINTS" ||
    /insufficient\s+points/i.test(message) ||
    /not enough points/i.test(message);

  if (isInsufficient) {
    const have = typeof error?.points === "number" ? error.points : 0;
    const need =
      typeof error?.requiredPoints === "number"
        ? error.requiredPoints
        : (fallbackRequiredPoints ?? 0);
    showInsufficientPointsAlert(have, need, language);
    return true;
  }

  if (message.trim()) {
    showAlert(
      translateNow("Payment failed", language),
      translateNow(message.trim(), language),
    );
    return true;
  }
  return false;
}

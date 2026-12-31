export type RecoveryVisibilityStatus = {
  linked?: boolean;
  identityStatus?: string | null;
} | null | undefined;

// Identities that are already resolved to exactly one account. These users do
// not need the legacy Account Recovery entry in Settings.
const HIDDEN_RECOVERY_STATUSES = new Set([
  "new_user",
  "linked",
  "linked_prod_id",
  "linked_verified_email",
  "imported_external_id",
  "new_relay_confirmed",
]);

// Show Account Recovery for legacy recovery, unresolved Apple Hide My Email
// accounts, owner-assisted reconciliation, and any unknown/unresolved status.
export function isRecoveryVisible(status: RecoveryVisibilityStatus): boolean {
  if (!status) return false;
  if (status.linked === true) return false;
  const identityStatus =
    typeof status.identityStatus === "string" ? status.identityStatus.trim() : "";
  if (!identityStatus) return true;
  return !HIDDEN_RECOVERY_STATUSES.has(identityStatus);
}

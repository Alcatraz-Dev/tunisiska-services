import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useFocusEffect, useRouter } from "expo-router";
import { useAuth, useUser } from "@clerk/clerk-expo";
import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";

import ScreenHeader from "@/app/components/ui/ScreenHeader";
import ThemedText from "@/app/components/ui/ThemedText";
import Input from "@/app/components/ui/Input";
import PrimaryButton from "@/app/components/ui/PrimaryButton";
import PressableScale from "@/app/components/ui/PressableScale";
import { useTheme } from "@/app/context/ThemeContext";
import { useThemeColors } from "@/app/theme";
import { radii, spacing } from "@/app/theme/spacing";
import { showAlert } from "@/app/utils/showAlert";
import { useLanguage } from "@/app/hooks/useLanguage";
import { translateNow } from "@/app/hooks/useTranslation";
import {
  claimRecoveryCode,
  completeLegacyVerification,
  getRecoveryStatus,
  issueRecoveryCode,
  startLegacyVerification,
  type RecoveryApiError,
  type RecoveryStatus,
} from "@/app/services/recoveryApi";

type StatusPhase = "idle" | "loading" | "success" | "error";

// Cold starts can briefly return no Clerk token while the cached session is
// restored. Retry these transient failures before showing an error state.
const STATUS_RETRY_DELAYS_MS = [300, 800, 1800, 3500];

// In-memory only. A revisit shows the last known status immediately while the
// fresh status request runs silently in the background.
const recoveryStatusCache = new Map<string, RecoveryStatus>();

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function isRetryableRecoveryError(error: unknown) {
  const apiError = error as RecoveryApiError;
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

export default function AccountRecoveryScreen() {
  const router = useRouter();
  const { resolvedTheme } = useTheme();
  const theme = useThemeColors();
  const { language } = useLanguage();
  const languageRef = useRef(language);
  languageRef.current = language;
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { user } = useUser();
  const userId = user?.id ?? null;
  // Treat undefined as still loading, never as signed out: on a physical
  // iPhone Clerk can report isLoaded before isSignedIn settles.
  const authPending = !isLoaded || isSignedIn === undefined;

  // Keep the changing Clerk function in a ref so it never re-triggers effects.
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const userIdRef = useRef<string | null>(userId);
  userIdRef.current = userId;
  const mountedRef = useRef(true);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const initialCachedStatus = userId ? recoveryStatusCache.get(userId) ?? null : null;
  const statusRef = useRef<RecoveryStatus | null>(initialCachedStatus);
  const statusOwnerRef = useRef<string | null>(initialCachedStatus ? userId : null);
  const previousUserIdRef = useRef<string | null | undefined>(undefined);

  const [status, setStatus] = useState<RecoveryStatus | null>(initialCachedStatus);
  const [statusPhase, setStatusPhase] = useState<StatusPhase>(
    initialCachedStatus ? "success" : "idle",
  );
  const [statusError, setStatusError] = useState("");
  const [busy, setBusy] = useState(false);
  const [issuedCode, setIssuedCode] = useState("");
  const [issuedExpiresAt, setIssuedExpiresAt] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [browserCode, setBrowserCode] = useState("");

  statusRef.current = status;

  const tr = useCallback((text: string) => translateNow(text, languageRef.current), []);

  const loadStatus = useCallback(async () => {
    if (!isLoaded || isSignedIn === undefined) return;
    if (isSignedIn !== true) {
      statusRef.current = null;
      statusOwnerRef.current = null;
      setStatus(null);
      setStatusPhase("success");
      setStatusError("");
      return;
    }
    // Deduplicate concurrent refresh/focus/foreground requests.
    if (inFlightRef.current) return inFlightRef.current;

    const hasStatus = statusRef.current !== null;
    if (!hasStatus) setStatusPhase("loading");
    setStatusError("");

    const work = (async () => {
      const maxAttempts = STATUS_RETRY_DELAYS_MS.length + 1;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        if (attempt > 0) await sleep(STATUS_RETRY_DELAYS_MS[attempt - 1]);
        if (!mountedRef.current) return;
        try {
          const next = await getRecoveryStatus(() => getTokenRef.current());
          if (!mountedRef.current) return;
          statusRef.current = next;
          statusOwnerRef.current = userIdRef.current;
          if (userIdRef.current) recoveryStatusCache.set(userIdRef.current, next);
          setStatus(next);
          setStatusPhase("success");
          setStatusError("");
          return;
        } catch (error) {
          if (!mountedRef.current) return;
          if (isRetryableRecoveryError(error) && attempt < maxAttempts - 1) continue;
          // Keep any previously loaded status visible. A background refresh
          // error must not replace the content or add an extra card.
          if (statusRef.current) {
            setStatusPhase("success");
            return;
          }
          const apiError = error as RecoveryApiError;
          setStatusError(apiError?.message || tr("Could not load recovery status."));
          setStatusPhase("error");
          setStatus(null);
          return;
        }
      }
    })();

    inFlightRef.current = work;
    try {
      await work;
    } finally {
      if (inFlightRef.current === work) inFlightRef.current = null;
    }
  }, [isLoaded, isSignedIn, tr]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset to the cached status for this account when the signed-in identity
  // changes, so another account's data is never shown.
  useEffect(() => {
    if (previousUserIdRef.current === userId) return;
    previousUserIdRef.current = userId;
    if (statusRef.current && statusOwnerRef.current === userId) return;
    const cached = userId ? recoveryStatusCache.get(userId) ?? null : null;
    statusOwnerRef.current = cached ? userId : null;
    statusRef.current = cached;
    setStatus(cached);
    setStatusPhase(cached ? "success" : "idle");
    setStatusError("");
  }, [userId]);

  useEffect(() => {
    if (!authPending) void loadStatus();
  }, [authPending, isLoaded, isSignedIn, loadStatus]);

  // Refresh once per screen visit without creating a render loop.
  useFocusEffect(
    useCallback(() => {
      if (!authPending) void loadStatus();
      return undefined;
    }, [authPending, loadStatus]),
  );

  // Refresh when the app returns from background (for example after browser
  // verification) and dedupe with any active request.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && !authPending) void loadStatus();
    });
    return () => subscription.remove();
  }, [authPending, loadStatus]);

  const finishLinked = useCallback(async () => {
    try {
      await user?.reload?.();
    } catch {
      // The server already linked the account; the next session refresh will
      // also update the server-controlled canonical metadata.
    }
    await showAlert(
      tr("Account linked"),
      tr("Your old account is now linked. Your profile, points, orders and referrals are available again."),
    );
    router.replace("/");
  }, [router, tr, user]);

  const recoveryErrorMessage = useCallback(
    (error: unknown, fallback: string) => {
      const apiError = error as RecoveryApiError;
      if (apiError?.code === "protected_account" || apiError?.code === "admin_manual_review") {
        return tr("This account needs owner-assisted recovery. Contact support.");
      }
      return apiError?.message || tr(fallback);
    },
    [tr],
  );

  const handleIssueCode = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await issueRecoveryCode(() => getTokenRef.current());
      setIssuedCode(result.code);
      setIssuedExpiresAt(result.expiresAt);
    } catch (error) {
      await showAlert(tr("Recovery code"), recoveryErrorMessage(error, "Could not create a recovery code."));
    } finally {
      setBusy(false);
    }
  };

  const handleClaimCode = async () => {
    if (busy) return;
    const code = recoveryCode.trim();
    if (!code) {
      await showAlert(tr("Recovery code"), tr("Enter your recovery code first."));
      return;
    }
    setBusy(true);
    try {
      await claimRecoveryCode(() => getTokenRef.current(), code);
      setRecoveryCode("");
      await finishLinked();
    } catch (error) {
      await showAlert(tr("Account recovery"), recoveryErrorMessage(error, "Could not link this account."));
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteBrowserCode = async (codeValue?: string) => {
    if (busy) return;
    const code = (codeValue ?? browserCode).trim();
    if (!code) {
      await showAlert(tr("Verification code"), tr("Paste the verification code shown on the browser page first."));
      return;
    }
    setBusy(true);
    try {
      await completeLegacyVerification(() => getTokenRef.current(), code);
      setBrowserCode("");
      await finishLinked();
    } catch (error) {
      await showAlert(tr("Account recovery"), recoveryErrorMessage(error, "Could not link this account."));
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOldAccount = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { legacyUrl } = await startLegacyVerification(() => getTokenRef.current());
      const returnUrl = Linking.createURL("/recovery-complete");
      const browserResult = await WebBrowser.openAuthSessionAsync(legacyUrl, returnUrl);
      if (browserResult.type === "success") {
        const parsed = Linking.parse(browserResult.url);
        const token =
          typeof parsed.queryParams?.token === "string" ? parsed.queryParams.token.trim() : "";
        if (token) {
          await completeLegacyVerification(() => getTokenRef.current(), token);
          setBrowserCode("");
          await finishLinked();
          return;
        }
      }
      await showAlert(
        tr("Verify old account"),
        tr(
          "If the browser showed a verification code, paste it below and press Finish linking. If you did not finish signing in, start again.",
        ),
      );
    } catch (error) {
      const apiError = error as RecoveryApiError;
      if (apiError?.code === "account_mismatch") {
        await showAlert(tr("Account recovery"), tr("That verification code belongs to another account."));
      } else {
        await showAlert(tr("Account recovery"), recoveryErrorMessage(error, "Could not start old-account verification."));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCopyCode = async () => {
    if (!issuedCode) return;
    await Clipboard.setStringAsync(issuedCode);
    await showAlert(tr("Copied"), tr("Store this code securely. It will not be shown again."));
  };

  if (authPending) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: theme.canvas, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator color={theme.primary} />
      </SafeAreaView>
    );
  }

  const cardStyle = {
    backgroundColor: theme.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: theme.border,
    padding: spacing.lg,
    gap: spacing.md,
  };

  return (
    <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1, backgroundColor: theme.canvas }}>
      <StatusBar style={resolvedTheme === "dark" ? "light" : "dark"} />
      <ScreenHeader
        title={tr("Account recovery")}
        subtitle={tr("Link an existing Tunisiska account")}
        showBack
      />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: spacing.gutter, paddingBottom: 48, gap: spacing.lg }}
      >
        {isSignedIn !== true ? (
          <View style={cardStyle}>
            <ThemedText variant="headline">{tr("Sign in first")}</ThemedText>
            <ThemedText variant="bodySm" tone="secondary">
              {tr(
                "Sign in with your new Production account. If you used Apple Hide My Email before, sign in with Apple first. Then return to this screen to link your old account.",
              )}
            </ThemedText>
            <PrimaryButton label={tr("Go to sign in")} onPress={() => router.replace("/(auth)/sign-in")} />
          </View>
        ) : (statusPhase === "loading" || statusPhase === "idle") && !status ? (
          <View style={{ paddingVertical: spacing.xl, alignItems: "center", gap: spacing.md }}>
            <ActivityIndicator color={theme.primary} />
            <ThemedText variant="caption" tone="secondary">
              {tr("Loading recovery status…")}
            </ThemedText>
          </View>
        ) : statusPhase === "error" && !status ? (
          <View style={cardStyle}>
            <ThemedText variant="headline">{tr("Recovery status is unavailable right now.")}</ThemedText>
            <ThemedText variant="bodySm" tone="secondary">
              {statusError || tr("Could not load recovery status.")}
            </ThemedText>
            <PrimaryButton label={tr("Try again")} onPress={() => void loadStatus()} />
          </View>
        ) : status?.linked ? (
          <View style={cardStyle}>
            <ThemedText variant="headline">{tr("Account already linked")}</ThemedText>
            <ThemedText variant="bodySm" tone="secondary">
              {tr("Your current sign-in is linked to your existing Tunisiska profile and data.")}
            </ThemedText>
            <PrimaryButton label={tr("Go to home")} onPress={() => router.replace("/")} />
          </View>
        ) : status?.instance === "development" ? (
          <View style={cardStyle}>
            <ThemedText variant="headline">{tr("Save a recovery code")}</ThemedText>
            <ThemedText variant="bodySm" tone="secondary">
              {tr(
                "This code links this existing account to your new Production account after migration. Store it securely. It is shown only once.",
              )}
            </ThemedText>
            <PrimaryButton
              label={issuedCode ? tr("Create a new code") : tr("Create recovery code")}
              onPress={handleIssueCode}
              loading={busy}
            />
            {issuedCode ? (
              <View style={{ gap: spacing.sm }}>
                <ThemedText variant="bodySm" style={{ fontWeight: "700" }} selectable>
                  {issuedCode}
                </ThemedText>
                <ThemedText variant="caption" tone="secondary">
                  {`${tr("Expires:")} ${issuedExpiresAt}`}
                </ThemedText>
                <PressableScale
                  onPress={handleCopyCode}
                  accessibilityRole="button"
                  style={{
                    borderWidth: 1,
                    borderColor: theme.border,
                    borderRadius: radii.md,
                    paddingVertical: spacing.sm,
                    alignItems: "center",
                  }}
                >
                  <ThemedText variant="bodySm" style={{ color: theme.primary, fontWeight: "600" }}>
                    {tr("Copy code")}
                  </ThemedText>
                </PressableScale>
              </View>
            ) : null}
          </View>
        ) : status?.identityStatus === "owner_assisted_required" ? (
          <View style={cardStyle}>
            <ThemedText variant="headline">{tr("Owner-assisted recovery needed")}</ThemedText>
            <ThemedText variant="bodySm" tone="secondary">
              {tr(
                "We could not safely match this sign-in to your existing account. Contact support to recover your account.",
              )}
            </ThemedText>
            <PrimaryButton
              label={tr("Contact support")}
              onPress={() => router.push("/(home)/profile/help-support" as any)}
            />
          </View>
        ) : status?.instance === "production" ? (
          <>
            {statusPhase === "error" && statusError ? (
              <View style={cardStyle}>
                <ThemedText variant="bodySm" tone="secondary">
                  {statusError}
                </ThemedText>
                <PrimaryButton label={tr("Try again")} onPress={() => void loadStatus()} variant="secondary" />
              </View>
            ) : null}
            <View style={cardStyle}>
              <ThemedText variant="headline">{tr("I have a recovery code")}</ThemedText>
              <ThemedText variant="bodySm" tone="secondary">
                {tr("Enter the code you saved before migration.")}
              </ThemedText>
              <Input
                value={recoveryCode}
                onChangeText={setRecoveryCode}
                placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
                autoCapitalize="characters"
                autoCorrect={false}
                style={{
                  minHeight: 48,
                  borderRadius: radii.md,
                  borderWidth: 1,
                  borderColor: theme.border,
                  backgroundColor: theme.canvas,
                  paddingHorizontal: spacing.md,
                  color: theme.textPrimary,
                }}
              />
              <PrimaryButton label={tr("Link account")} onPress={handleClaimCode} loading={busy} />
            </View>

            <View style={cardStyle}>
              <ThemedText variant="headline">{tr("I do not have a recovery code")}</ThemedText>
              <ThemedText variant="bodySm" tone="secondary">
                {tr(
                  "Verify the old account you used before migration. Sign in to that old account in the browser. This works even if you never opened the app before migration.",
                )}
              </ThemedText>
              <PrimaryButton
                label={tr("Verify old account in browser")}
                onPress={handleVerifyOldAccount}
                loading={busy}
              />
              <Input
                value={browserCode}
                onChangeText={setBrowserCode}
                placeholder={tr("Paste verification code from browser")}
                autoCapitalize="none"
                autoCorrect={false}
                style={{
                  minHeight: 48,
                  borderRadius: radii.md,
                  borderWidth: 1,
                  borderColor: theme.border,
                  backgroundColor: theme.canvas,
                  paddingHorizontal: spacing.md,
                  color: theme.textPrimary,
                }}
              />
              <PrimaryButton
                label={tr("Finish linking")}
                onPress={() => handleCompleteBrowserCode()}
                loading={busy}
              />
            </View>
          </>
        ) : (
          <View style={cardStyle}>
            <ThemedText variant="bodySm" tone="secondary">
              {tr("Recovery status could not be loaded. Try again or open this screen again.")}
            </ThemedText>
            <PrimaryButton label={tr("Try again")} onPress={() => void loadStatus()} />
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useRouter } from "expo-router";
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
import {
  claimRecoveryCode,
  completeLegacyVerification,
  getRecoveryStatus,
  issueRecoveryCode,
  startLegacyVerification,
  type RecoveryApiError,
  type RecoveryStatus,
} from "@/app/services/recoveryApi";

export default function AccountRecoveryScreen() {
  const router = useRouter();
  const { resolvedTheme } = useTheme();
  const theme = useThemeColors();
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { user } = useUser();

  const [status, setStatus] = useState<RecoveryStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [issuedCode, setIssuedCode] = useState("");
  const [issuedExpiresAt, setIssuedExpiresAt] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [browserCode, setBrowserCode] = useState("");

  const loadStatus = useCallback(async () => {
    if (!isLoaded || !isSignedIn) {
      setStatus(null);
      setStatusLoading(false);
      return;
    }
    setStatusLoading(true);
    try {
      setStatus(await getRecoveryStatus(getToken));
    } catch (error) {
      const apiError = error as RecoveryApiError;
      await showAlert("Account recovery", apiError?.message || "Could not load recovery status.");
    } finally {
      setStatusLoading(false);
    }
  }, [getToken, isLoaded, isSignedIn]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const finishLinked = useCallback(async () => {
    try {
      await user?.reload?.();
    } catch {
      // The server already linked the account; the next session refresh will
      // also update the server-controlled canonical metadata.
    }
    await showAlert(
      "Account linked",
      "Your old account is now linked. Your profile, points, orders and referrals are available again.",
    );
    router.replace("/");
  }, [router, user]);

  const handleIssueCode = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await issueRecoveryCode(getToken);
      setIssuedCode(result.code);
      setIssuedExpiresAt(result.expiresAt);
    } catch (error) {
      const apiError = error as RecoveryApiError;
      await showAlert(
        "Recovery code",
        apiError?.code === "protected_account" || apiError?.code === "admin_manual_review"
          ? "This account needs owner-assisted recovery. Contact support."
          : apiError?.message || "Could not create a recovery code.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleClaimCode = async () => {
    if (busy) return;
    const code = recoveryCode.trim();
    if (!code) {
      await showAlert("Recovery code", "Enter your recovery code first.");
      return;
    }
    setBusy(true);
    try {
      await claimRecoveryCode(getToken, code);
      setRecoveryCode("");
      await finishLinked();
    } catch (error) {
      const apiError = error as RecoveryApiError;
      await showAlert(
        "Account recovery",
        apiError?.code === "protected_account" || apiError?.code === "admin_manual_review"
          ? "This account needs owner-assisted recovery. Contact support."
          : apiError?.message || "Could not link this account.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteBrowserCode = async (codeValue?: string) => {
    if (busy) return;
    const code = (codeValue ?? browserCode).trim();
    if (!code) {
      await showAlert("Verification code", "Paste the verification code shown on the browser page first.");
      return;
    }
    setBusy(true);
    try {
      await completeLegacyVerification(getToken, code);
      setBrowserCode("");
      await finishLinked();
    } catch (error) {
      const apiError = error as RecoveryApiError;
      await showAlert(
        "Account recovery",
        apiError?.code === "protected_account" || apiError?.code === "admin_manual_review"
          ? "This account needs owner-assisted recovery. Contact support."
          : apiError?.message || "Could not link this account.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOldAccount = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { legacyUrl } = await startLegacyVerification(getToken);
      const returnUrl = Linking.createURL("/recovery-complete");
      const browserResult = await WebBrowser.openAuthSessionAsync(legacyUrl, returnUrl);
      if (browserResult.type === "success") {
        const parsed = Linking.parse(browserResult.url);
        const token =
          typeof parsed.queryParams?.token === "string" ? parsed.queryParams.token.trim() : "";
        if (token) {
          await completeLegacyVerification(getToken, token);
          setBrowserCode("");
          await finishLinked();
          return;
        }
      }
      await showAlert(
        "Verify old account",
        "If the browser showed a verification code, paste it below and press Finish linking. If you did not finish signing in, start again.",
      );
    } catch (error) {
      const apiError = error as RecoveryApiError;
      if (apiError?.code === "account_mismatch") {
        await showAlert("Account recovery", "That verification code belongs to another account.");
      } else {
        await showAlert(
          "Account recovery",
          apiError?.code === "protected_account" || apiError?.code === "admin_manual_review"
            ? "This account needs owner-assisted recovery. Contact support."
            : apiError?.message || "Could not start old-account verification.",
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCopyCode = async () => {
    if (!issuedCode) return;
    await Clipboard.setStringAsync(issuedCode);
    await showAlert("Copied", "Store this code securely. It will not be shown again.");
  };

  if (!isLoaded) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: theme.canvas, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator color={theme.primary} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1, backgroundColor: theme.canvas }}>
      <StatusBar style={resolvedTheme === "dark" ? "light" : "dark"} />
      <ScreenHeader title="Account recovery" subtitle="Link an existing Tunisiska account" showBack />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: spacing.gutter, paddingBottom: 48, gap: spacing.lg }}
      >
        {!isSignedIn ? (
          <View
            style={{
              backgroundColor: theme.surface,
              borderRadius: radii.lg,
              borderWidth: 1,
              borderColor: theme.border,
              padding: spacing.lg,
              gap: spacing.md,
            }}
          >
            <ThemedText variant="headline">Sign in first</ThemedText>
            <ThemedText variant="bodySm" tone="secondary">
              Sign in with your new Production account. If you used Apple Hide My Email before, sign in with Apple first.
              Then return to this screen to link your old account.
            </ThemedText>
            <PrimaryButton label="Go to sign in" onPress={() => router.replace("/(auth)/sign-in")} />
          </View>
        ) : statusLoading ? (
          <View style={{ paddingVertical: spacing.xl, alignItems: "center" }}>
            <ActivityIndicator color={theme.primary} />
          </View>
        ) : status?.linked ? (
          <View
            style={{
              backgroundColor: theme.surface,
              borderRadius: radii.lg,
              borderWidth: 1,
              borderColor: theme.border,
              padding: spacing.lg,
              gap: spacing.md,
            }}
          >
            <ThemedText variant="headline">Account already linked</ThemedText>
            <ThemedText variant="bodySm" tone="secondary">
              Your current sign-in is linked to your existing Tunisiska profile and data.
            </ThemedText>
            <PrimaryButton label="Go to home" onPress={() => router.replace("/")} />
          </View>
        ) : status?.instance === "development" ? (
          <View
            style={{
              backgroundColor: theme.surface,
              borderRadius: radii.lg,
              borderWidth: 1,
              borderColor: theme.border,
              padding: spacing.lg,
              gap: spacing.md,
            }}
          >
            <ThemedText variant="headline">Save a recovery code</ThemedText>
            <ThemedText variant="bodySm" tone="secondary">
              This code links this existing account to your new Production account after migration. Store it securely.
              It is shown only once.
            </ThemedText>
            <PrimaryButton
              label={issuedCode ? "Create a new code" : "Create recovery code"}
              onPress={handleIssueCode}
              loading={busy}
            />
            {issuedCode ? (
              <View style={{ gap: spacing.sm }}>
                <ThemedText variant="bodySm" style={{ fontWeight: "700" }} selectable>
                  {issuedCode}
                </ThemedText>
                <ThemedText variant="caption" tone="secondary">
                  Expires: {issuedExpiresAt}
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
                    Copy code
                  </ThemedText>
                </PressableScale>
              </View>
            ) : null}
          </View>
        ) : status?.instance === "production" ? (
          <>
            <View
              style={{
                backgroundColor: theme.surface,
                borderRadius: radii.lg,
                borderWidth: 1,
                borderColor: theme.border,
                padding: spacing.lg,
                gap: spacing.md,
              }}
            >
              <ThemedText variant="headline">I have a recovery code</ThemedText>
              <ThemedText variant="bodySm" tone="secondary">
                Enter the code you saved before migration.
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
              <PrimaryButton label="Link account" onPress={handleClaimCode} loading={busy} />
            </View>

            <View
              style={{
                backgroundColor: theme.surface,
                borderRadius: radii.lg,
                borderWidth: 1,
                borderColor: theme.border,
                padding: spacing.lg,
                gap: spacing.md,
              }}
            >
              <ThemedText variant="headline">I do not have a recovery code</ThemedText>
              <ThemedText variant="bodySm" tone="secondary">
                Verify the old account you used before migration. Sign in to that old account in the browser. This works
                even if you never opened the app before migration.
              </ThemedText>
              <PrimaryButton
                label="Verify old account in browser"
                onPress={handleVerifyOldAccount}
                loading={busy}
              />
              <Input
                value={browserCode}
                onChangeText={setBrowserCode}
                placeholder="Paste verification code from browser"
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
                label="Finish linking"
                onPress={() => handleCompleteBrowserCode()}
                loading={busy}
              />
            </View>
          </>
        ) : (
          <View
            style={{
              backgroundColor: theme.surface,
              borderRadius: radii.lg,
              borderWidth: 1,
              borderColor: theme.border,
              padding: spacing.lg,
            }}
          >
            <ThemedText variant="bodySm" tone="secondary">
              Recovery status could not be loaded. Pull back and open this screen again.
            </ThemedText>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

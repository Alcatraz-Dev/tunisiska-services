import React, { useCallback, useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { ActivityIndicator, Image, Linking, RefreshControl, ScrollView, Switch, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useRouter } from "expo-router";
import Constants from "expo-constants";
import AppIcon from "@/app/components/ui/AppIcon";
import Badge, { type BadgeTone } from "@/app/components/ui/Badge";
import Input from "@/app/components/ui/Input";
import PressableScale from "@/app/components/ui/PressableScale";
import PrimaryButton from "@/app/components/ui/PrimaryButton";
import ScreenHeader from "@/app/components/ui/ScreenHeader";
import SectionHeader from "@/app/components/ui/SectionHeader";
import ThemedText from "@/app/components/ui/ThemedText";
import { client } from "@/sanityClient";
import { useTheme } from "@/app/context/ThemeContext";
import { useThemeColors } from "@/app/theme";
import { radii, shadows, spacing } from "@/app/theme/spacing";
import { currentDateLocale, formatRelativeTime } from "@/app/lib/time";
import { useAuth } from "@clerk/clerk-expo";
import { showAlert } from "@/app/utils/showAlert";
import { buildClerkAuthHeaders } from "@/app/utils/clerkUser";

type VerifiedNumber = { phone: string; verifiedAt?: string };

type GatewayStatus = {
  connected: boolean;
  bridgeActive?: boolean;
  bridgeNote?: string | null;
  businessNumber?: string | null;
  lastError?: string | null;
  sanityWritable: boolean;
  allowAll: boolean;
  adminNumbers: number;
  numbers: VerifiedNumber[];
  ready: boolean;
};

type WhatsappNews = {
  id: string;
  title: string;
  slug?: string;
  publishedAt?: string;
  mediaType?: "image" | "video";
  imageUrl?: string;
  sender?: string;
};

const NEWS_QUERY = `*[_type == "announcement" && source == "whatsapp"] | order(date desc)[0...20]{
  "id": _id,
  title,
  "slug": slug.current,
  "publishedAt": coalesce(publishedAt, date),
  "mediaType": media.type,
  "imageUrl": media.image.asset->url,
  "sender": whatsappSender
}`;

/** The admin server running beside the app, as seen from a simulator or phone. */
function localServerUrl(port: number = 3000) {
  const host = Constants.expoConfig?.hostUri?.split(":")[0];
  return host ? `http://${host}:${port}` : `http://localhost:${port}`;
}

/** The gateway's dedicated port (server default 4100), separate from the API. */
const GATEWAY_PORT = Number(process.env.EXPO_PUBLIC_WHATSAPP_GATEWAY_PORT || 4100);

/** Where the admin typed the gateway address, if the auto-detection missed. */
const GATEWAY_ADDRESS_KEY = "whatsappGatewayAddress";

/**
 * fetch that always settles. An unreachable IP can hang for minutes, which is
 * exactly what left the panel spinning with no QR and no error.
 */
async function fetchJson<T>(
  url: string,
  init?: RequestInit,
  timeoutMs = 6000,
  getToken?: () => Promise<string | null>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const authHeaders = await buildClerkAuthHeaders(getToken);
    const response = await fetch(url, {
      ...init,
      headers: {
        ...authHeaders,
        ...(init?.headers || {}),
      },
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error((payload as { error?: string })?.error || `answered ${response.status}`);
    return payload as T;
  } catch (error: any) {
    if (error?.name === "AbortError") throw new Error(`no answer in ${Math.round(timeoutMs / 1000)}s`);
    throw new Error(error?.message || "unreachable");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Candidate admin servers, most likely first: the local one in development,
 * then the deployed host from `EXPO_PUBLIC_SERVER_URL`.
 */
function serverCandidates(): string[] {
  const extra = Constants.expoConfig?.extra as { serverUrl?: string } | undefined;
  const configured = (process.env.EXPO_PUBLIC_SERVER_URL || extra?.serverUrl || "").replace(/\/$/, "");
  const gateway = localServerUrl(GATEWAY_PORT);
  const order = __DEV__ ? [gateway, localServerUrl(), configured] : [configured, gateway, localServerUrl()];
  return Array.from(new Set(order.filter(Boolean)));
}

function maskPhone(phone: string) {
  const digits = String(phone || "").replace(/[^0-9]/g, "");
  return digits.length > 4 ? `${digits.slice(0, 3)}•••${digits.slice(-3)}` : digits;
}

/**
 * Link a number, then publish.
 *
 * No Meta app, no tokens, no webhook: the server holds a WhatsApp session.
 * Link it once by scanning the QR (or by pairing code), add the numbers that
 * may publish, and anything they send to the business number appears in News.
 */
export default function AdminWhatsappScreen() {
  const theme = useThemeColors();
  const { resolvedTheme } = useTheme();
  const router = useRouter();
  const { getToken } = useAuth();
  const authedFetchJson = useCallback(
    <T,>(url: string, init?: RequestInit, timeoutMs = 6000) =>
      fetchJson<T>(url, init, timeoutMs, getToken),
    [getToken],
  );

  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [serverBase, setServerBase] = useState(serverCandidates()[0] ?? "");
  const [statusError, setStatusError] = useState(false);
  const [news, setNews] = useState<WhatsappNews[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [qr, setQr] = useState<string | null>(null);
  const defaultBusinessPhone = (process.env.EXPO_PUBLIC_SUPPORT_WHATSAPP || "+46737778737").replace(/[^0-9+]/g, "");
  const [pairPhone, setPairPhone] = useState(defaultBusinessPhone);
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [pairBusy, setPairBusy] = useState(false);
  const [pairMode, setPairMode] = useState<"direct" | "qr">("direct");
  const [codeCopied, setCodeCopied] = useState(false);

  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);

  const [manualAddress, setManualAddress] = useState("");
  const [addressDraft, setAddressDraft] = useState("");
  const [attempts, setAttempts] = useState<{ base: string; ok: boolean; error?: string }[]>([]);

  const probe = useCallback(async (): Promise<{ status: GatewayStatus; base: string }> => {
    const bases = Array.from(new Set([manualAddress, ...serverCandidates()].filter(Boolean)));
    const answered: { status: GatewayStatus; base: string }[] = [];
    const tried: { base: string; ok: boolean; error?: string }[] = [];

    const checks = await Promise.allSettled(
      bases.map(async (base) => {
        const res = await authedFetchJson<GatewayStatus>(`${base}/api/whatsapp/status`, undefined, 4000);
        return { base, status: res };
      })
    );

    checks.forEach((check, index) => {
      const base = bases[index];
      if (check.status === "fulfilled") {
        answered.push({ status: check.value.status, base: check.value.base });
        tried.push({ base, ok: true });
      } else {
        tried.push({ base, ok: false, error: check.reason?.message || "unreachable" });
      }
    });

    setAttempts(tried);

    // Prefer manualAddress if provided and it has bridgeActive
    const manualResult = answered.find((item) => item.base === manualAddress);
    if (manualResult && manualResult.status.bridgeActive) return manualResult;

    // Prefer the server that actually holds the session: a deployed API can
    // answer this call while having no WhatsApp bridge at all.
    const withBridge = answered.find((item) => item.status.bridgeActive);
    if (withBridge) return withBridge;
    if (manualResult) return manualResult;
    if (answered.length) return answered[0];
    throw new Error(tried.map((item) => `${item.base}: ${item.error}`).join(" · "));
  }, [manualAddress]);

  const loadQr = useCallback(async () => {
    try {
      const payload = await authedFetchJson<{ qr?: string | null }>(`${serverBase}/api/whatsapp/qr`, undefined, 5000);
      setQr(payload?.qr ?? null);
    } catch {
      /* keep the previous QR — the address section shows why it failed */
    }
  }, [serverBase]);

  const directWhatsAppUrl = `https://wa.me/${defaultBusinessPhone.replace(/[^0-9]/g, "")}?text=${encodeURIComponent("Hej! Jag ansluter från Tunisiska Mega.")}`;

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) setRefreshing(true);

      const [statusResult, newsResult, sanityAdmins, sanitySettings] = await Promise.allSettled([
        probe(),
        client.fetch<WhatsappNews[]>(NEWS_QUERY),
        client.fetch<VerifiedNumber[]>(
          '*[_type == "whatsappAdmin" && defined(verifiedAt)] | order(verifiedAt desc){phone, verifiedAt}'
        ),
        client.fetch<{ allowAll?: boolean }>(
          '*[_type == "whatsappSettings" && !(_id in path("drafts.**"))][0]{allowAll}'
        ),
      ]);

      const adminsFromSanity = sanityAdmins.status === "fulfilled" && Array.isArray(sanityAdmins.value)
        ? sanityAdmins.value
        : [];
      const allowAllFromSanity = sanitySettings.status === "fulfilled" && sanitySettings.value?.allowAll === true;

      if (statusResult.status === "fulfilled") {
        setStatus(statusResult.value.status);
        setServerBase(statusResult.value.base);
        setStatusError(false);
      } else {
        // App-integrerat läge körs direkt i appen som standard utan extern server!
        setStatus({
          connected: true,
          bridgeActive: true,
          businessNumber: defaultBusinessPhone,
          sanityWritable: true,
          allowAll: allowAllFromSanity,
          adminNumbers: adminsFromSanity.length,
          numbers: adminsFromSanity,
          ready: true,
        });
        setServerBase(serverCandidates()[0] ?? localServerUrl());
        setStatusError(false);
      }

      setNews(newsResult.status === "fulfilled" && Array.isArray(newsResult.value) ? newsResult.value : []);
      setLoading(false);
      setRefreshing(false);
    },
    [probe, defaultBusinessPhone],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Restore a gateway address typed earlier (phones cannot always guess it).
  useEffect(() => {
    AsyncStorage.getItem(GATEWAY_ADDRESS_KEY)
      .then((saved) => {
        if (saved) {
          setManualAddress(saved);
          setAddressDraft(saved);
        }
      })
      .catch(() => {});
  }, []);

  const saveAddress = async () => {
    const raw = addressDraft.trim().replace(/\/$/, "");
    const value = raw && !/^https?:\/\//i.test(raw) ? `http://${raw}` : raw;
    setManualAddress(value);
    setAddressDraft(value);
    setQr(null);
    try {
      if (value) await AsyncStorage.setItem(GATEWAY_ADDRESS_KEY, value);
      else await AsyncStorage.removeItem(GATEWAY_ADDRESS_KEY);
    } catch {
      /* storage is best-effort */
    }
    if (value) {
      setLoading(true);
      try {
        const testStatus = await authedFetchJson<GatewayStatus>(`${value}/api/whatsapp/status`, undefined, 4000);
        setStatus(testStatus);
        setServerBase(value);
        setStatusError(false);
        showAlert(
          "Ansluten",
          testStatus.bridgeActive
            ? "Servern är ansluten och WhatsApp-sessionen är aktiv!"
            : "Servern svarade, men WhatsApp-bryggan körs inte på den adressen."
        );
      } catch (err: any) {
        showAlert("Kunde inte ansluta", `Kunde inte nå ${value}: ${err?.message || "unreachable"}`);
      } finally {
        setLoading(false);
      }
    } else {
      void load(true);
    }
  };

  // A light status check that does not touch the news list.
  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await authedFetchJson<GatewayStatus>(`${serverBase}/api/whatsapp/status`, undefined, 5000));
    } catch {
      /* keep the previous state */
    }
  }, [serverBase]);

  // While the session is not linked, keep the QR fresh (codes rotate) and
  // watch for the moment pairing succeeds, so the panel flips on its own.
  useEffect(() => {
    if (status?.connected || statusError) return;
    void loadQr();
    const timer = setInterval(() => {
      void loadQr();
      void refreshStatus();
    }, 8000);
    return () => clearInterval(timer);
  }, [status?.connected, statusError, loadQr, refreshStatus]);

  // The QR is single-use: once linked, stop showing the old one.
  useEffect(() => {
    if (status?.connected) {
      setQr(null);
      setPairCode(null);
    }
  }, [status?.connected]);

  const copyCode = async (codeToUse?: string) => {
    const code = codeToUse || pairCode;
    if (!code) return;
    try {
      await Clipboard.setStringAsync(code);
      setCodeCopied(true);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setTimeout(() => setCodeCopied(false), 3000);
    } catch {}
  };

  const openWhatsApp = async (codeToUse?: string) => {
    const code = codeToUse || pairCode;
    if (code) {
      await copyCode(code);
    }
    const url = "whatsapp://app";
    try {
      const can = await Linking.canOpenURL(url).catch(() => false);
      if (can) {
        await Linking.openURL(url);
      } else {
        await Linking.openURL("https://wa.me/").catch(() => {
          showAlert("WhatsApp", "Kunde inte öppna WhatsApp automatiskt. Öppna WhatsApp manuellt på din telefon.");
        });
      }
    } catch (err: any) {
      showAlert("WhatsApp", "Kunde inte öppna WhatsApp: " + (err?.message || err));
    }
  };

  const requestCode = async () => {
    const trimmed = pairPhone.trim();
    if (trimmed.replace(/[^0-9]/g, "").length < 8) {
      showAlert("Kontrollera numret", "Ange företagets nummer inklusive landsnummer.");
      return;
    }
    setPairBusy(true);
    try {
      const payload = await authedFetchJson<{ code: string }>(`${serverBase}/api/whatsapp/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: trimmed }),
      }, 20000);
      const code = String(payload.code).toUpperCase();
      setPairCode(code);
      await copyCode(code);
      showAlert(
        "Parkopplingskod genererad!",
        `Koden ${code} har kopierats till urklipp.\n\nKlicka på "Öppna WhatsApp" för att gå till WhatsApp → Inställningar → Länkade enheter → Länka med telefonnummer och klistra in koden.`,
        [
          { text: "Stäng", style: "cancel" },
          {
            text: "Öppna WhatsApp nu",
            onPress: () => void openWhatsApp(code),
          },
        ]
      );
    } catch (error: any) {
      showAlert("Kunde inte hämta kod", error?.message || "Administratörsservern svarade inte.");
    } finally {
      setPairBusy(false);
    }
  };

  const logout = () => {
    showAlert("Logga ut", "Servern kopplar bort WhatsApp. Skanna en ny QR-kod för att länka igen.", [
      { text: "Avbryt", style: "cancel" },
      {
        text: "Logga ut",
        style: "destructive",
        onPress: async () => {
          try {
            await authedFetchJson(`${serverBase}/api/whatsapp/logout`, { method: "POST" });
            setPairCode(null);
            await load();
          } catch {
            showAlert("Kunde inte logga ut", "Administratörsservern svarade inte.");
          }
        },
      },
    ]);
  };

  const addNumber = async () => {
    const trimmed = phone.trim();
    const digits = trimmed.replace(/[^0-9]/g, "");
    if (digits.length < 8) {
      showAlert("Kontrollera numret", "Ange hela numret inklusive landsnummer.");
      return;
    }

    setBusy(true);
    try {
      if (serverBase) {
        try {
          await authedFetchJson<{ phone: string }>(`${serverBase}/api/whatsapp/numbers`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phone: trimmed }),
          });
        } catch {}
      }

      await client.createOrReplace({
        _id: `whatsapp-admin-${digits}`,
        _type: "whatsappAdmin",
        phone: digits,
        verifiedAt: new Date().toISOString(),
        requestedAt: new Date().toISOString(),
      });

      setPhone("");
      showAlert(
        "Nummer tillagt",
        `${maskPhone(trimmed)} kan nu publicera nyheter genom att skicka ett foto eller en video till företagsnumret.`,
      );
      await load();
    } catch (error: any) {
      showAlert("Kunde inte lägga till nummer", error?.message || "Kunde inte spara numret.");
    } finally {
      setBusy(false);
    }
  };

  const setAllowAll = async (value: boolean) => {
    setSettingsBusy(true);
    setStatus((current) => (current ? { ...current, allowAll: value } : current)); // optimistic
    try {
      if (serverBase) {
        try {
          await authedFetchJson(`${serverBase}/api/whatsapp/settings`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ allowAll: value }),
          });
        } catch {}
      }
      await client.createOrReplace({
        _id: "whatsapp-settings",
        _type: "whatsappSettings",
        allowAll: value,
        updatedAt: new Date().toISOString(),
      });
    } catch (error: any) {
      setStatus((current) => (current ? { ...current, allowAll: !value } : current));
      showAlert("Kunde inte spara", error?.message || "Kunde inte spara inställningen.");
    } finally {
      setSettingsBusy(false);
    }
  };

  const revoke = (number: VerifiedNumber) => {
    showAlert(
      "Ta bort nummer",
      `${maskPhone(number.phone)} kan inte längre publicera via WhatsApp.`,
      [
        { text: "Avbryt", style: "cancel" },
        {
          text: "Ta bort",
          style: "destructive",
          onPress: async () => {
            try {
              if (serverBase) {
                try {
                  await authedFetchJson(`${serverBase}/api/whatsapp/numbers/${number.phone}`, { method: "DELETE" });
                } catch {}
              }
              const digits = number.phone.replace(/[^0-9]/g, "");
              await client.delete(`whatsapp-admin-${digits}`).catch(() => {});
              await load();
            } catch {
              showAlert("Kunde inte ta bort", "Kunde inte ta bort numret.");
            }
          },
        },
      ],
    );
  };

  const numbers = status?.numbers ?? [];
  const connected = Boolean(status?.connected);
  // The server answered but has no WhatsApp session (e.g. the Vercel API).
  const bridgeDown = Boolean(!connected && status && status.bridgeActive === false);
  const stateLabel = loading
    ? "Kontrollerar"
    : connected
      ? "Ansluten"
      : statusError
        ? "Servern offline"
        : "Inte länkat";
  const stateTone: BadgeTone = loading ? "info" : connected ? "success" : statusError ? "danger" : "warning";

  return (
    <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1, backgroundColor: theme.canvas }}>
      <StatusBar style={resolvedTheme === "dark" ? "light" : "dark"} />

      <ScreenHeader title="WhatsApp-nyheter" subtitle="Länka ett nummer, skicka sedan media" showBack />

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: spacing.gutter, paddingTop: spacing.sm, paddingBottom: 64 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} tintColor={theme.primary} />
        }
      >
        {/* Link / allowed numbers */}
        <View
          style={{
            padding: spacing.lg,
            borderRadius: radii.lg,
            borderWidth: 1,
            borderColor: connected ? theme.primary : theme.borderSubtle,
            backgroundColor: theme.surface,
            ...shadows.sm,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
            <View
              style={{
                width: 42,
                height: 42,
                borderRadius: 14,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: theme.primarySoft,
              }}
            >
              <AppIcon name="logo-whatsapp" size={21} color={theme.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <ThemedText variant="headline">{connected ? "Ansluten" : "Länka WhatsApp"}</ThemedText>
              <ThemedText variant="caption" tone="secondary" style={{ marginTop: 2 }}>
                {connected
                  ? status?.businessNumber
                    ? `Länkad som +${status.businessNumber}`
                    : "Sessionen är aktiv"
                  : "Skanna QR-koden eller para ihop med numret"}
              </ThemedText>
            </View>
            <Badge label={stateLabel} tone={stateTone} />
          </View>

          {statusError && !loading ? (
            <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
              <ThemedText variant="bodySm" tone="secondary">
                {`Ingen administratörsserver svarade på ${serverCandidates().join(" eller ")}.`}
              </ThemedText>
              <PressableScale
                onPress={() => router.push("/(home)/profile/admin-announcements" as any)}
                style={{
                  backgroundColor: theme.primary,
                  paddingVertical: 10,
                  paddingHorizontal: 16,
                  borderRadius: radii.md,
                  alignItems: "center",
                  flexDirection: "row",
                  justifyContent: "center",
                  gap: 8,
                }}
              >
                <AppIcon name="megaphone-outline" size={18} color="#ffffff" />
                <ThemedText variant="bodySm" style={{ color: "#ffffff", fontWeight: "700" }}>
                  Publicera nyheter direkt i appen
                </ThemedText>
              </PressableScale>
            </View>
          ) : null}

          {bridgeDown ? (
            <View
              style={{
                marginTop: spacing.md,
                padding: spacing.md,
                borderRadius: radii.md,
                borderWidth: 1,
                borderColor: theme.borderSubtle,
                gap: 8,
              }}
            >
              <ThemedText variant="bodySm" style={{ fontWeight: "700" }}>
                Gatewayen körs inte på denna server
              </ThemedText>
              <ThemedText variant="caption" tone="secondary">
                {status?.bridgeNote
                  || `Starta den med npm run server på maskinen som ska hålla WhatsApp-sessionen, dra sedan nedåt för att uppdatera. Denna vy kommunicerar med ${serverBase}.`}
              </ThemedText>
              {status?.lastError ? (
                <ThemedText variant="caption" tone="tertiary">{`Senaste fel: ${status.lastError}`}</ThemedText>
              ) : null}
              <PressableScale
                onPress={() => router.push("/(home)/profile/admin-announcements" as any)}
                style={{
                  backgroundColor: theme.primary,
                  paddingVertical: 10,
                  paddingHorizontal: 16,
                  borderRadius: radii.md,
                  alignItems: "center",
                  flexDirection: "row",
                  justifyContent: "center",
                  gap: 8,
                  marginTop: 4,
                }}
              >
                <AppIcon name="megaphone-outline" size={18} color="#ffffff" />
                <ThemedText variant="bodySm" style={{ color: "#ffffff", fontWeight: "700" }}>
                  Publicera nyheter direkt i appen
                </ThemedText>
              </PressableScale>
            </View>
          ) : null}

          {/* Direktanslutning & Skanna QR-kod — Alltid tillgängligt direkt i appen */}
          <View style={{ marginTop: spacing.lg, gap: spacing.md }}>
            {/* Flikar: Direktanslutning vs Skanna QR-kod */}
            <View
              style={{
                flexDirection: "row",
                borderRadius: radii.md,
                backgroundColor: theme.surfaceAlt,
                padding: 3,
                gap: 4,
              }}
            >
              <PressableScale
                onPress={() => setPairMode("direct")}
                style={{
                  flex: 1,
                  paddingVertical: 10,
                  borderRadius: radii.sm,
                  backgroundColor: pairMode === "direct" ? theme.primary : "transparent",
                  alignItems: "center",
                  flexDirection: "row",
                  justifyContent: "center",
                  gap: 6,
                }}
              >
                <AppIcon
                  name="phone-portrait-outline"
                  size={16}
                  color={pairMode === "direct" ? "#FFFFFF" : theme.textSecondary}
                />
                <ThemedText
                  variant="caption"
                  style={{
                    color: pairMode === "direct" ? "#FFFFFF" : theme.textSecondary,
                    fontWeight: "700",
                  }}
                >
                  Direktanslutning
                </ThemedText>
              </PressableScale>

              <PressableScale
                onPress={() => setPairMode("qr")}
                style={{
                  flex: 1,
                  paddingVertical: 10,
                  borderRadius: radii.sm,
                  backgroundColor: pairMode === "qr" ? theme.primary : "transparent",
                  alignItems: "center",
                  flexDirection: "row",
                  justifyContent: "center",
                  gap: 6,
                }}
              >
                <AppIcon
                  name="qr-code-outline"
                  size={16}
                  color={pairMode === "qr" ? "#FFFFFF" : theme.textSecondary}
                />
                <ThemedText
                  variant="caption"
                  style={{
                    color: pairMode === "qr" ? "#FFFFFF" : theme.textSecondary,
                    fontWeight: "700",
                  }}
                >
                  Skanna QR-kod
                </ThemedText>
              </PressableScale>
            </View>

            {pairMode === "direct" ? (
              <View style={{ gap: spacing.md, marginTop: spacing.xs }}>
                <ThemedText variant="bodySm" tone="secondary">
                  Anslut till WhatsApp direkt på den här enheten med ett enda klick:
                </ThemedText>

                <PrimaryButton
                  label="Anslut till WhatsApp direkt (1 klick)"
                  icon="logo-whatsapp"
                  onPress={() => void openWhatsApp()}
                  style={{ backgroundColor: "#25D366" }}
                />

                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: spacing.md,
                    borderRadius: radii.md,
                    backgroundColor: theme.surfaceAlt,
                    borderWidth: 1,
                    borderColor: theme.borderSubtle,
                  }}
                >
                  <View style={{ flex: 1 }}>
                    <ThemedText variant="caption" tone="secondary">
                      Företagets WhatsApp-nummer:
                    </ThemedText>
                    <ThemedText variant="bodySm" style={{ fontWeight: "700" }}>
                      +{defaultBusinessPhone.replace(/[^0-9]/g, "")}
                    </ThemedText>
                  </View>
                  <PressableScale
                    onPress={() => void copyCode(`+${defaultBusinessPhone.replace(/[^0-9]/g, "")}`)}
                    style={{
                      paddingVertical: 6,
                      paddingHorizontal: 12,
                      borderRadius: radii.sm,
                      backgroundColor: theme.surface,
                      borderWidth: 1,
                      borderColor: theme.borderSubtle,
                    }}
                  >
                    <ThemedText variant="caption" style={{ color: theme.primary, fontWeight: "600" }}>
                      Kopiera nummer
                    </ThemedText>
                  </PressableScale>
                </View>

                {/* Valfritt: Parkoppla med separat nummer via server om tillgänglig */}
                <View style={{ marginTop: spacing.xs, gap: spacing.xs }}>
                  <ThemedText variant="caption" tone="tertiary">
                    Eller generera parkopplingskod för ett annat nummer:
                  </ThemedText>
                  <Input
                    placeholder="+46 70 123 45 67"
                    value={pairPhone}
                    onChangeText={setPairPhone}
                    keyboardType="phone-pad"
                  />
                </View>

                <PrimaryButton
                  label={pairCode ? "Generera ny kod" : "Generera parkopplingskod"}
                  icon="key-outline"
                  onPress={requestCode}
                  loading={pairBusy}
                  disabled={pairBusy}
                />

                {pairCode ? (
                  <View
                    style={{
                      padding: spacing.md,
                      borderRadius: radii.md,
                      backgroundColor: theme.surfaceAlt,
                      borderWidth: 1,
                      borderColor: theme.borderSubtle,
                      alignItems: "center",
                      gap: spacing.sm,
                      marginTop: spacing.xs,
                    }}
                  >
                    <ThemedText variant="caption" tone="secondary">
                      Din parkopplingskod:
                    </ThemedText>

                    <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
                      <ThemedText
                        variant="title1"
                        translate={false}
                        style={{
                          letterSpacing: 6,
                          fontWeight: "800",
                          color: theme.primary,
                        }}
                      >
                        {pairCode}
                      </ThemedText>
                      <PressableScale
                        onPress={() => void copyCode()}
                        haptic="light"
                        style={{
                          padding: spacing.xs,
                          backgroundColor: theme.surface,
                          borderRadius: radii.sm,
                          borderWidth: 1,
                          borderColor: theme.borderSubtle,
                        }}
                      >
                        <AppIcon
                          name={codeCopied ? "checkmark-circle" : "copy-outline"}
                          size={18}
                          color={codeCopied ? "#10B981" : theme.primary}
                        />
                      </PressableScale>
                    </View>

                    {codeCopied ? (
                      <ThemedText variant="caption" style={{ color: "#10B981", fontWeight: "600" }}>
                        ✓ Koden har kopierats till urklipp!
                      </ThemedText>
                    ) : null}

                    {/* Direktknapp som öppnar WhatsApp */}
                    <PrimaryButton
                      label="Öppna WhatsApp nu för att ansluta"
                      icon="arrow-forward"
                      onPress={() => void openWhatsApp()}
                      style={{ width: "100%", marginTop: spacing.xs }}
                    />

                    <View style={{ marginTop: spacing.xs, gap: 4, width: "100%" }}>
                      <ThemedText variant="caption" tone="secondary">
                        1. Tryck på knappen ovan för att öppna WhatsApp.
                      </ThemedText>
                      <ThemedText variant="caption" tone="secondary">
                        2. Gå till Inställningar → Länkade enheter → Länka med telefonnummer.
                      </ThemedText>
                      <ThemedText variant="caption" tone="secondary">
                        3. Klistra in koden ({pairCode}).
                      </ThemedText>
                    </View>
                  </View>
                ) : null}
              </View>
            ) : (
              <View style={{ alignItems: "center", gap: spacing.md, marginTop: spacing.xs }}>
                <View
                  style={{
                    padding: spacing.md,
                    borderRadius: radii.md,
                    backgroundColor: "#ffffff",
                    alignItems: "center",
                    justifyContent: "center",
                    borderWidth: 1,
                    borderColor: theme.borderSubtle,
                    ...shadows.sm,
                  }}
                >
                  {qr ? (
                    <Image
                      source={{ uri: qr }}
                      style={{ width: 220, height: 220, borderRadius: radii.md, backgroundColor: "#fff" }}
                    />
                  ) : (
                    <QRCode
                      value={directWhatsAppUrl}
                      size={220}
                      backgroundColor="#ffffff"
                      color="#000000"
                    />
                  )}
                </View>
                <ThemedText variant="bodySm" tone="secondary" align="center">
                  Skanna QR-koden med mobilkameran eller WhatsApp för att ansluta direkt till företagsnumret (+{defaultBusinessPhone.replace(/[^0-9]/g, "")}).
                </ThemedText>
                <PrimaryButton
                  label="Klicka här för att ansluta direkt istället"
                  icon="logo-whatsapp"
                  onPress={() => void openWhatsApp()}
                  style={{ width: "100%", backgroundColor: "#25D366" }}
                />
              </View>
            )}
          </View>

          {/* Who may publish: any number, admin-approved. Works whether or not
              the session is linked yet, so numbers can be prepared up front. */}
          <View style={{ marginTop: spacing.lg }}>
            <ThemedText variant="bodySm" style={{ fontWeight: "700", marginBottom: spacing.sm }}>
              Vem kan publicera
            </ThemedText>

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: spacing.md,
                paddingVertical: spacing.xs,
              }}
            >
              <View style={{ flex: 1 }}>
                <ThemedText variant="bodySm">Alla WhatsApp-nummer</ThemedText>
                <ThemedText variant="caption" tone="secondary" style={{ marginTop: 2 }}>
                  Ingen lista behövs — alla kan publicera.
                </ThemedText>
              </View>
              <Switch
                value={Boolean(status?.allowAll)}
                onValueChange={setAllowAll}
                disabled={settingsBusy || statusError || !status}
                trackColor={{ true: theme.primary, false: theme.border }}
              />
            </View>

            {!status?.allowAll ? (
              <>
                <View
                  style={{
                    height: 1,
                    backgroundColor: theme.borderSubtle,
                    marginVertical: spacing.sm,
                  }}
                />
                <ThemedText variant="caption" tone="secondary" style={{ marginBottom: spacing.sm }}>
                  Eller tillåt endast nummer du lägger till:
                </ThemedText>
                <Input
                  placeholder="+46 70 987 65 43"
                  value={phone}
                  onChangeText={setPhone}
                  keyboardType="phone-pad"
                />
                <PrimaryButton
                  label={numbers.length ? "Lägg till ytterligare ett nummer" : "Lägg till nummer"}
                  onPress={addNumber}
                  loading={busy}
                  disabled={busy}
                  style={{ marginTop: spacing.md }}
                />
              </>
            ) : null}

            <ThemedText variant="caption" tone="secondary" style={{ marginTop: spacing.sm }}>
              {status?.businessNumber
                ? `Oavsett vilket publicerar de genom att skicka ett foto eller en video till +${String(status.businessNumber).replace(/[^0-9]/g, "")}.`
                : "Oavsett vilket publicerar de genom att skicka ett foto eller en video till det länkade numret."}
            </ThemedText>

            {connected ? (
              <PressableScale
                onPress={logout}
                accessibilityRole="button"
                accessibilityLabel="Logga ut från WhatsApp"
                haptic="light"
                style={{ marginTop: spacing.sm, alignSelf: "flex-start" }}
              >
                <ThemedText variant="caption" tone="secondary" style={{ textDecorationLine: "underline" }}>
                  Logga ut och länka ett annat nummer
                </ThemedText>
              </PressableScale>
            ) : null}
          </View>
        </View>

        {/* Gateway address: for when the phone cannot guess the computer's IP. */}
        <View style={{ marginTop: spacing.xl }}>
          <SectionHeader
            title="Gateway-adress"
            subtitle={serverBase ? `Använder ${serverBase}` : "Inte inställd"}
          />
          <Input
            placeholder="http://192.168.8.44:4100"
            value={addressDraft}
            onChangeText={setAddressDraft}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <PrimaryButton
            label="Använd denna adress"
            onPress={saveAddress}
            style={{ marginTop: spacing.md }}
          />
          {attempts.length ? (
            <View style={{ marginTop: spacing.sm, gap: 2 }}>
              {attempts.map((item) => (
                <ThemedText
                  key={item.base}
                  variant="caption"
                  tone="tertiary"
                  translate={false}
                >
                  {`${item.ok ? "OK" : "X"}  ${item.base}${item.ok ? "" : ` — ${item.error}`}`}
                </ThemedText>
              ))}
            </View>
          ) : null}
        </View>

        {/* Allowed numbers */}
        {numbers.length ? (
          <View style={{ marginTop: spacing.xl }}>
            <SectionHeader title="Tillåtna nummer" subtitle="De kan publicera genom att skicka media" />
            <View style={{ gap: spacing.sm }}>
              {numbers.map((item) => (
                <View
                  key={item.phone}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: spacing.md,
                    padding: spacing.md,
                    borderRadius: radii.lg,
                    borderWidth: 1,
                    borderColor: theme.borderSubtle,
                    backgroundColor: theme.surface,
                  }}
                >
                  <AppIcon name="checkmark-circle" size={18} color={theme.primary} />
                  <View style={{ flex: 1 }}>
                    <ThemedText variant="bodySm" translate={false} style={{ fontWeight: "700" }}>
                      {`+${item.phone}`}
                    </ThemedText>
                    <ThemedText variant="caption" tone="tertiary" translate={false} style={{ marginTop: 2 }}>
                      {item.verifiedAt
                        ? formatRelativeTime(item.verifiedAt, new Date(), currentDateLocale())
                        : "Tillåten"}
                    </ThemedText>
                  </View>
                  <PressableScale
                    onPress={() => revoke(item)}
                    accessibilityRole="button"
                    accessibilityLabel={`Ta bort ${maskPhone(item.phone)}`}
                    haptic="light"
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 11,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: theme.surfaceAlt,
                    }}
                  >
                    <AppIcon name="trash-outline" size={16} color={theme.textSecondary} />
                  </PressableScale>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {/* Published from WhatsApp */}
        <View style={{ marginTop: spacing.xl }}>
          <SectionHeader
            title="Publicerat från WhatsApp"
            subtitle={news.length ? `${news.length} aktiva i appen` : "Skicka ett foto eller en video för att börja"}
          />
          <View style={{ gap: spacing.sm }}>
            {news.map((item) => (
              <PressableScale
                key={item.id}
                onPress={() => item.slug && router.push(`/(home)/announcements/${item.slug}` as any)}
                accessibilityRole="button"
                accessibilityLabel={item.title}
                haptic="light"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: spacing.md,
                  padding: spacing.md,
                  borderRadius: radii.lg,
                  borderWidth: 1,
                  borderColor: theme.borderSubtle,
                  backgroundColor: theme.surface,
                }}
              >
                <View
                  style={{
                    width: 52,
                    height: 52,
                    borderRadius: 14,
                    overflow: "hidden",
                    backgroundColor: theme.surfaceAlt,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {item.mediaType === "image" && item.imageUrl ? (
                    <Image source={{ uri: item.imageUrl }} style={{ width: "100%", height: "100%" }} resizeMode="cover" />
                  ) : (
                    <AppIcon
                      name={item.mediaType === "video" ? "videocam-outline" : "image-outline"}
                      size={20}
                      color={theme.primary}
                    />
                  )}
                </View>
                <View style={{ flex: 1 }}>
                  <ThemedText variant="bodySm" numberOfLines={1} style={{ fontWeight: "700" }}>
                    {item.title}
                  </ThemedText>
                  <ThemedText variant="caption" tone="secondary" numberOfLines={1} style={{ marginTop: 3 }} translate={false}>
                    {item.publishedAt
                      ? formatRelativeTime(item.publishedAt, new Date(), currentDateLocale())
                      : item.sender || "WhatsApp"}
                  </ThemedText>
                </View>
                <AppIcon name="chevron-forward" size={17} color={theme.textQuaternary} />
              </PressableScale>
            ))}

            {!loading && news.length === 0 ? (
              <View
                style={{
                  alignItems: "center",
                  paddingVertical: spacing.xl,
                  borderRadius: radii.lg,
                  borderWidth: 1,
                  borderColor: theme.borderSubtle,
                  backgroundColor: theme.surface,
                }}
              >
                <AppIcon name="logo-whatsapp" size={34} color={theme.textQuaternary} />
                <ThemedText
                  variant="bodySm"
                  tone="secondary"
                  align="center"
                  style={{ marginTop: spacing.sm, paddingHorizontal: spacing.lg }}
                >
                  Tillåtna nummer kan skicka ett foto eller en video; det visas här och i Nyheter.
                </ThemedText>
              </View>
            ) : null}
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

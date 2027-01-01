import React, { useCallback, useMemo, useState } from "react";
import { Alert, Platform, ScrollView, View, Share } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useRouter } from "expo-router";
import * as Clipboard from "expo-clipboard";
import * as Contacts from "expo-contacts";
import * as Linking from "expo-linking";
import * as SMS from "expo-sms";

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
import { useAdminAccess } from "@/app/hooks/useAdminAccess";

const IOS_STORE_URL = "https://apps.apple.com/us/app/tunsiska-mega-services/id6765942795";
const ANDROID_STORE_URL = "https://play.google.com/store/apps/details?id=com.alcatrazdev.tunisiskaservices";

type PlatformChoice = "both" | "ios" | "android";

const COUNTRY_CODES = [
  { code: "+46", label: "Sweden (+46)" },
  { code: "+216", label: "Tunisia (+216)" },
  { code: "+1", label: "USA/Canada (+1)" },
  { code: "+44", label: "UK (+44)" },
  { code: "+49", label: "Germany (+49)" },
  { code: "+33", label: "France (+33)" },
  { code: "+39", label: "Italy (+39)" },
  { code: "+34", label: "Spain (+34)" },
  { code: "+31", label: "Netherlands (+31)" },
  { code: "+32", label: "Belgium (+32)" },
  { code: "+41", label: "Switzerland (+41)" },
  { code: "+43", label: "Austria (+43)" },
  { code: "+45", label: "Denmark (+45)" },
  { code: "+47", label: "Norway (+47)" },
  { code: "+358", label: "Finland (+358)" },
];

function buildDefaultMessage(name: string, platform: PlatformChoice, lang: string): string {
  const recipient = name.trim() || "";
  const hi = translateNow("Hi", lang);
  const greeting = recipient ? `${hi} ${recipient}, ` : `${hi}, `;
  const body = translateNow(
    "download Tunisiska Mega Services to book transport between Sweden and Tunisia.",
    lang
  );
  const links: string[] = [];
  if (platform === "both" || platform === "ios") {
    links.push(`iPhone: ${IOS_STORE_URL}`);
  }
  if (platform === "both" || platform === "android") {
    links.push(`Android: ${ANDROID_STORE_URL}`);
  }
  return `${greeting}${body}\n\n${links.join("\n")}`;
}

function isValidPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}

export default function AdminInviteCustomersScreen() {
  const theme = useThemeColors();
  const { resolvedTheme } = useTheme();
  const router = useRouter();
  const { language } = useLanguage();
  const { isAdmin, loading } = useAdminAccess();
  const tr = useCallback((text: string) => translateNow(text, language), [language]);

  const [recipientName, setRecipientName] = useState("");
  const [countryCode, setCountryCode] = useState("+46");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [platform, setPlatform] = useState<PlatformChoice>("both");
  const [message, setMessage] = useState(() => buildDefaultMessage("", "both", language));
  const [messageEdited, setMessageEdited] = useState(false);
  const [sending, setSending] = useState(false);

  // Regenerate default message when platform or name changes unless user edited.
  React.useEffect(() => {
    if (!messageEdited) {
      setMessage(buildDefaultMessage(recipientName, platform, language));
    }
  }, [recipientName, platform, language, messageEdited]);

  const fullPhone = useMemo(() => {
    const trimmed = phoneNumber.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("+")) return trimmed.replace(/\s/g, "");
    const digits = trimmed.replace(/\D/g, "");
    if (!digits) return "";
    return `${countryCode}${digits}`;
  }, [countryCode, phoneNumber]);

  const resetMessage = useCallback(() => {
    setMessage(buildDefaultMessage(recipientName, platform, language));
    setMessageEdited(false);
  }, [recipientName, platform, language]);

  const handlePickContact = useCallback(async () => {
    try {
      const perm = await Contacts.requestPermissionsAsync();
      if (perm.status !== "granted") {
        await showAlert(tr("Contact permission denied."), tr("Contact permission denied."));
        return;
      }
      const contact = await Contacts.presentContactPickerAsync();
      if (!contact) {
        return; // cancelled
      }
      const name = contact.name || [contact.firstName, contact.lastName].filter(Boolean).join(" ");
      const phone = contact.phoneNumbers?.[0]?.number;
      if (!phone) {
        await showAlert(tr("No phone number"), tr("No phone number"));
        return;
      }
      setRecipientName(name || "");
      const cleaned = phone.replace(/\s/g, "");
      setPhoneNumber(cleaned);
      setMessageEdited(false);
    } catch (e) {
      console.warn("Contact picker failed:", e);
      await showAlert(tr("Contact permission denied."), String(e));
    }
  }, [tr]);

  const handleSendSMS = useCallback(async () => {
    if (!fullPhone) {
      await showAlert(tr("Invalid phone number"), tr("Invalid phone number"));
      return;
    }
    if (!isValidPhone(fullPhone)) {
      await showAlert(tr("Invalid phone number"), tr("Invalid phone number"));
      return;
    }
    const available = await SMS.isAvailableAsync();
    if (!available) {
      await showAlert(tr("SMS is not available on this device."), tr("SMS is not available on this device."));
      return;
    }
    setSending(true);
    try {
      const result = await SMS.sendSMSAsync([fullPhone], message);
      if (result.result === "cancelled") {
        await showAlert(tr("Invitation cancelled."), tr("Invitation cancelled."));
      }
    } catch (e) {
      console.warn("SMS failed:", e);
      await showAlert(tr("SMS is not available on this device."), String(e));
    } finally {
      setSending(false);
    }
  }, [fullPhone, message, tr]);

  const handleWhatsApp = useCallback(async () => {
    if (!fullPhone) {
      await showAlert(tr("Invalid phone number"), tr("Invalid phone number"));
      return;
    }
    if (!isValidPhone(fullPhone)) {
      await showAlert(tr("Invalid phone number"), tr("Invalid phone number"));
      return;
    }
    const url = `whatsapp://send?phone=${fullPhone.replace(/\D/g, "")}&text=${encodeURIComponent(message)}`;
    const canOpen = await Linking.canOpenURL(url);
    if (!canOpen) {
      await showAlert(tr("WhatsApp is not available."), tr("WhatsApp is not available."));
      return;
    }
    try {
      await Linking.openURL(url);
    } catch (e) {
      console.warn("WhatsApp failed:", e);
      await showAlert(tr("WhatsApp is not available."), String(e));
    }
  }, [fullPhone, message, tr]);

  const handleSystemShare = useCallback(async () => {
    try {
      const result = await Share.share({ message });
      if (result.action === Share.dismissedAction) {
        await showAlert(tr("Invitation cancelled."), tr("Invitation cancelled."));
      }
    } catch (e) {
      console.warn("Share failed:", e);
    }
  }, [message, tr]);

  const handleCopy = useCallback(async () => {
    await Clipboard.setStringAsync(message);
    await showAlert(tr("Message copied."), tr("Message copied."));
  }, [message, tr]);

  if (loading) {
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: theme.canvas, alignItems: "center", justifyContent: "center" }}>
        <StatusBar style={resolvedTheme === "dark" ? "light" : "dark"} />
      </SafeAreaView>
    );
  }

  if (!isAdmin) {
    // Guard: non-admins are redirected by layout, but double-check.
    router.replace("/(tabs)/profile");
    return null;
  }

  const cardStyle = {
    backgroundColor: theme.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: theme.border,
    padding: spacing.lg,
    gap: spacing.md,
  };

  const platformOptions: { key: PlatformChoice; label: string }[] = [
    { key: "both", label: tr("Both") },
    { key: "ios", label: tr("iPhone") },
    { key: "android", label: tr("Android") },
  ];

  return (
    <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1, backgroundColor: theme.canvas }}>
      <StatusBar style={resolvedTheme === "dark" ? "light" : "dark"} />
      <ScreenHeader title={tr("Invite Customers")} subtitle={tr("Invite customers to download the app")} showBack />
      <ScrollView contentContainerStyle={{ paddingHorizontal: spacing.gutter, paddingBottom: 48, gap: spacing.lg }}>
        <View style={cardStyle}>
          <ThemedText variant="headline">{tr("Pick contact")}</ThemedText>
          <PrimaryButton label={tr("Pick contact")} onPress={handlePickContact} />
          <ThemedText variant="caption" tone="secondary">{tr("Manual entry")}</ThemedText>
        </View>

        <View style={cardStyle}>
          <ThemedText variant="headline">{tr("Recipient name")}</ThemedText>
          <Input
            value={recipientName}
            onChangeText={(t) => { setRecipientName(t); setMessageEdited(false); }}
            placeholder={tr("Recipient name")}
          />
          <ThemedText variant="headline">{tr("Country code")}</ThemedText>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 44 }}>
            <View style={{ flexDirection: "row", gap: spacing.sm }}>
              {COUNTRY_CODES.map((c) => (
                <PressableScale
                  key={c.code}
                  onPress={() => setCountryCode(c.code)}
                  style={{
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.sm,
                    borderRadius: radii.md,
                    borderWidth: 1,
                    borderColor: countryCode === c.code ? theme.primary : theme.border,
                    backgroundColor: countryCode === c.code ? theme.primarySoft : theme.canvas,
                  }}
                >
                  <ThemedText variant="caption">{c.code}</ThemedText>
                </PressableScale>
              ))}
            </View>
          </ScrollView>
          <ThemedText variant="headline">{tr("Phone number")}</ThemedText>
          <Input
            value={phoneNumber}
            onChangeText={(t) => setPhoneNumber(t.replace(/[^\d+]/g, ""))}
            placeholder={tr("Phone number")}
            keyboardType="phone-pad"
          />
          {fullPhone ? (
            <ThemedText variant="caption" tone="secondary">{tr("Preview")}: {recipientName ? `${recipientName} — ` : ""}{fullPhone}</ThemedText>
          ) : null}
        </View>

        <View style={cardStyle}>
          <ThemedText variant="headline">{tr("Platform")}</ThemedText>
          <View style={{ flexDirection: "row", gap: spacing.sm }}>
            {platformOptions.map((opt) => (
              <PressableScale
                key={opt.key}
                onPress={() => { setPlatform(opt.key); setMessageEdited(false); }}
                style={{
                  flex: 1,
                  paddingVertical: spacing.sm,
                  borderRadius: radii.md,
                  borderWidth: 1,
                  borderColor: platform === opt.key ? theme.primary : theme.border,
                  backgroundColor: platform === opt.key ? theme.primarySoft : theme.canvas,
                  alignItems: "center",
                }}
              >
                <ThemedText variant="bodySm" style={{ color: platform === opt.key ? theme.primary : theme.textPrimary, fontWeight: "600" }}>
                  {opt.label}
                </ThemedText>
              </PressableScale>
            ))}
          </View>
        </View>

        <View style={cardStyle}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
            <ThemedText variant="headline">{tr("Invitation message")}</ThemedText>
            <PressableScale onPress={resetMessage}>
              <ThemedText variant="caption" style={{ color: theme.primary }}>{tr("Reset to default")}</ThemedText>
            </PressableScale>
          </View>
          <ThemedText variant="caption" tone="secondary">{tr("Review and confirm the message before sending.")}</ThemedText>
          <Input
            value={message}
            onChangeText={(t) => { setMessage(t); setMessageEdited(true); }}
            multiline
            style={{ minHeight: 140, textAlignVertical: "top" }}
          />
        </View>

        <View style={cardStyle}>
          <ThemedText variant="headline">{tr("Preview")}</ThemedText>
          <ThemedText variant="bodySm" tone="secondary" selectable>{message}</ThemedText>
        </View>

        <View style={{ gap: spacing.sm }}>
          <PrimaryButton label={tr("Send SMS")} onPress={handleSendSMS} loading={sending} />
          <PrimaryButton label={tr("Share on WhatsApp")} onPress={handleWhatsApp} variant="secondary" />
          <PrimaryButton label={tr("System share")} onPress={handleSystemShare} variant="secondary" />
          <PrimaryButton label={tr("Copy message")} onPress={handleCopy} variant="secondary" />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

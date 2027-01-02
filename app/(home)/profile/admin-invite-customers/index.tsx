import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import * as Clipboard from "expo-clipboard";
import {
  Contact,
  ContactField,
  getPermissionsAsync,
  requestPermissionsAsync,
} from "expo-contacts";
import * as SMS from "expo-sms";

import ScreenHeader from "@/app/components/ui/ScreenHeader";
import ThemedText from "@/app/components/ui/ThemedText";
import PrimaryButton from "@/app/components/ui/PrimaryButton";
import PressableScale from "@/app/components/ui/PressableScale";
import AppIcon from "@/app/components/ui/AppIcon";
import { useTheme } from "@/app/context/ThemeContext";
import { useThemeColors, fontFamily } from "@/app/theme";
import { radii, shadows, spacing } from "@/app/theme/spacing";
import { showAlert } from "@/app/utils/showAlert";
import { useLanguage } from "@/app/hooks/useLanguage";
import { translateNow } from "@/app/hooks/useTranslation";
import { useAdminAccess } from "@/app/hooks/useAdminAccess";
import {
  COUNTRIES,
  PLATFORM_OPTIONS,
  buildDefaultInviteBody,
  buildInviteMessage,
  buildManualPhone,
  getInitials,
  getStoreLinks,
  hasContactsAccess,
  isValidPhone,
  mapContactDetails,
  type ContactRecipient,
  type PlatformChoice,
} from "@/app/utils/inviteCustomers";

const CONTACT_FIELDS = [
  ContactField.FULL_NAME,
  ContactField.GIVEN_NAME,
  ContactField.FAMILY_NAME,
  ContactField.PHONES,
  ContactField.THUMBNAIL,
  ContactField.IMAGE,
] as const;

export default function AdminInviteCustomersScreen() {
  const theme = useThemeColors();
  const { resolvedTheme } = useTheme();
  const insets = useSafeAreaInsets();
  const { language } = useLanguage();
  const { isAdmin, loading } = useAdminAccess();
  const tr = useCallback((text: string) => translateNow(text, language), [language]);
  const isRTL = language === "ar";

  const [contact, setContact] = useState<ContactRecipient | null>(null);
  const [manualName, setManualName] = useState("");
  const [countryCode, setCountryCode] = useState("+46");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [platform, setPlatform] = useState<PlatformChoice>("both");
  const [body, setBody] = useState(() => buildDefaultInviteBody("", tr));
  const [messageEdited, setMessageEdited] = useState(false);
  const [picking, setPicking] = useState(false);
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const [countryModalOpen, setCountryModalOpen] = useState(false);
  const [failedAvatarUri, setFailedAvatarUri] = useState<string | null>(null);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    []
  );

  // Route protection lives in the profile layout's single guard. This screen
  // only blocks its content until the server-verified admin result is ready,
  // so a re-check can never navigate away while the admin is using it.
  const recipientName = contact ? contact.name : manualName.trim();

  // Keep the default message in sync with the recipient name and language
  // until the admin edits the message.
  useEffect(() => {
    if (!messageEdited) {
      setBody(buildDefaultInviteBody(recipientName, tr));
    }
  }, [recipientName, tr, messageEdited]);

  const selectedContactPhone = useMemo(() => {
    if (!contact) return "";
    const found = contact.phones.find((entry) => entry.id === contact.selectedPhoneId);
    return found?.number || contact.phones[0]?.number || "";
  }, [contact]);

  const fullPhone = useMemo(() => {
    if (contact) return selectedContactPhone;
    return buildManualPhone(countryCode, phoneNumber);
  }, [contact, selectedContactPhone, countryCode, phoneNumber]);

  const storeLinks = useMemo(() => getStoreLinks(platform, tr), [platform, tr]);

  const fullMessage = useMemo(
    () => buildInviteMessage(body, platform, tr),
    [body, platform, tr]
  );

  const resetMessage = useCallback(() => {
    setBody(buildDefaultInviteBody(recipientName, tr));
    setMessageEdited(false);
  }, [recipientName, tr]);

  const handlePickContact = useCallback(async () => {
    if (picking) return;
    setPicking(true);
    try {
      let permission = await getPermissionsAsync();
      if (!hasContactsAccess(permission)) {
        permission = await requestPermissionsAsync();
      }
      if (!hasContactsAccess(permission)) {
        await showAlert(
          tr("Contact permission denied."),
          tr("Allow contacts access in Settings to pick a contact."),
          [
            { text: tr("Cancel"), style: "cancel" },
            { text: tr("Open Settings"), onPress: () => void Linking.openSettings() },
          ]
        );
        return;
      }

      // Class-based API (expo-contacts 58). The legacy
      // presentContactPickerAsync export throws at runtime.
      const picked = await Contact.presentPicker();
      if (!picked) return; // User cancelled the native picker.

      const details = await picked.getDetails(CONTACT_FIELDS);
      const mapped = mapContactDetails(details);

      if (!mapped.phones.length) {
        await showAlert(
          tr("No phone number"),
          tr("This contact has no phone number. Enter a number manually.")
        );
        return;
      }

      setContact(mapped);
      setMessageEdited(false);
    } catch (error) {
      console.warn("Contact picker failed:", error);
      await showAlert(
        tr("Could not open contacts"),
        tr("Close Contacts and try again, or enter the number manually.")
      );
    } finally {
      setPicking(false);
    }
  }, [picking, tr]);

  const handleRemoveRecipient = useCallback(() => {
    setContact(null);
    setFailedAvatarUri(null);
  }, []);

  const requirePhone = useCallback(async (): Promise<string | null> => {
    if (!fullPhone) {
      await showAlert(tr("Add a recipient first."), "");
      return null;
    }
    if (!isValidPhone(fullPhone)) {
      await showAlert(tr("Invalid phone number"), tr("Enter a valid phone number."));
      return null;
    }
    return fullPhone;
  }, [fullPhone, tr]);

  const handleSendSMS = useCallback(async () => {
    const phone = await requirePhone();
    if (!phone) return;
    const available = await SMS.isAvailableAsync().catch(() => false);
    if (!available) {
      await showAlert(tr("SMS is not available on this device."), "");
      return;
    }
    setSending(true);
    try {
      await SMS.sendSMSAsync([phone], fullMessage);
    } catch (error) {
      console.warn("SMS failed:", error);
      await showAlert(tr("SMS is not available on this device."), "");
    } finally {
      setSending(false);
    }
  }, [requirePhone, fullMessage, tr]);

  const handleWhatsApp = useCallback(async () => {
    const phone = await requirePhone();
    if (!phone) return;
    const digits = phone.replace(/\D/g, "");
    const text = encodeURIComponent(fullMessage);
    const appUrl = `whatsapp://send?phone=${digits}&text=${text}`;
    const webUrl = `https://wa.me/${digits}?text=${text}`;
    try {
      const canOpenApp = await Linking.canOpenURL(appUrl).catch(() => false);
      await Linking.openURL(canOpenApp ? appUrl : webUrl);
    } catch (error) {
      console.warn("WhatsApp failed:", error);
      await showAlert(tr("WhatsApp is not available."), "");
    }
  }, [requirePhone, fullMessage, tr]);

  const handleSystemShare = useCallback(async () => {
    try {
      await Share.share({ message: fullMessage });
    } catch (error) {
      console.warn("Share failed:", error);
      await showAlert(tr("Could not share the invitation. Try again."), "");
    }
  }, [fullMessage, tr]);

  const handleCopy = useCallback(async () => {
    try {
      const ok = await Clipboard.setStringAsync(fullMessage);
      if (!ok) throw new Error("copy_failed");
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
    } catch (error) {
      console.warn("Copy failed:", error);
      await showAlert(tr("Could not copy the message. Try again."), "");
    }
  }, [fullMessage, tr]);

  if (loading || !isAdmin) {
    return (
      <SafeAreaView
        style={{
          flex: 1,
          backgroundColor: theme.canvas,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <StatusBar style={resolvedTheme === "dark" ? "light" : "dark"} />
        <ActivityIndicator color={theme.primary} />
      </SafeAreaView>
    );
  }

  const cardStyle = {
    backgroundColor: theme.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: theme.borderSubtle,
    padding: spacing.lg,
    gap: spacing.md,
    ...shadows.sm,
  };

  const sectionLabelStyle = {
    letterSpacing: 0.7,
    textTransform: "uppercase" as const,
  };

  const inputStyle = {
    height: 48,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.surfaceAlt,
    paddingHorizontal: spacing.md,
    color: theme.textPrimary,
    fontFamily: fontFamily.regular,
    fontSize: 15,
    textAlign: isRTL ? ("right" as const) : ("left" as const),
  };

  const messageInputStyle = {
    minHeight: 112,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.surfaceAlt,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    color: theme.textPrimary,
    fontFamily: fontFamily.regular,
    fontSize: 15,
    lineHeight: 22,
    textAlignVertical: "top" as const,
    textAlign: isRTL ? ("right" as const) : ("left" as const),
  };

  const currentCountry =
    COUNTRIES.find((country) => country.code === countryCode) || COUNTRIES[0];

  return (
    <SafeAreaView edges={["top", "left", "right"]} style={{ flex: 1, backgroundColor: theme.canvas }}>
      <StatusBar style={resolvedTheme === "dark" ? "light" : "dark"} />
      <ScreenHeader
        title={tr("Invite Customers")}
        subtitle={tr("Invite customers to download the app")}
        showBack
      />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingHorizontal: spacing.gutter,
            paddingTop: spacing.xs,
            paddingBottom: spacing.huge + insets.bottom,
            gap: spacing.lg,
          }}
        >
          {/* Recipient */}
          <View style={cardStyle}>
            <ThemedText variant="overline" tone="secondary" style={sectionLabelStyle}>
              {tr("Recipient")}
            </ThemedText>

            {contact ? (
              <View style={{ gap: spacing.md }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: spacing.md,
                    borderRadius: radii.lg,
                    borderWidth: 1,
                    borderColor: theme.borderSubtle,
                    backgroundColor: theme.surfaceAlt,
                    padding: spacing.md,
                  }}
                >
                  {contact.avatarUri && failedAvatarUri !== contact.avatarUri ? (
                    <Image
                      key={contact.avatarUri}
                      source={{ uri: contact.avatarUri }}
                      onError={() => setFailedAvatarUri(contact.avatarUri)}
                      style={{
                        width: 46,
                        height: 46,
                        borderRadius: 23,
                        backgroundColor: theme.surfaceSunken,
                      }}
                    />
                  ) : (
                    <View
                      style={{
                        width: 46,
                        height: 46,
                        borderRadius: 23,
                        backgroundColor: theme.primarySoft,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <ThemedText
                        variant="headline"
                        translate={false}
                        style={{ color: theme.primary }}
                      >
                        {getInitials(contact.name)}
                      </ThemedText>
                    </View>
                  )}
                  <View style={{ flex: 1, gap: 2 }}>
                    <ThemedText variant="headline" numberOfLines={1}>
                      {contact.name || tr("Customer")}
                    </ThemedText>
                    <ThemedText variant="bodySm" tone="secondary" numberOfLines={1} translate={false}>
                      {selectedContactPhone}
                    </ThemedText>
                  </View>
                  <PressableScale
                    onPress={() => void handlePickContact()}
                    haptic="selection"
                    accessibilityRole="button"
                    accessibilityLabel={tr("Change")}
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: radii.pill,
                      borderWidth: 1,
                      borderColor: theme.border,
                      backgroundColor: theme.surface,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <AppIcon name="swap-horizontal" size={18} color={theme.primary} />
                  </PressableScale>
                  <PressableScale
                    onPress={handleRemoveRecipient}
                    haptic="light"
                    accessibilityRole="button"
                    accessibilityLabel={tr("Remove")}
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: radii.pill,
                      borderWidth: 1,
                      borderColor: theme.border,
                      backgroundColor: theme.surface,
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <AppIcon name="close" size={18} color={theme.textSecondary} />
                  </PressableScale>
                </View>

                {contact.phones.length > 1 ? (
                  <View style={{ gap: spacing.sm }}>
                    <ThemedText variant="caption" tone="secondary">
                      {tr("Select number")}
                    </ThemedText>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.sm }}>
                      {contact.phones.map((entry) => {
                        const selected = entry.id === contact.selectedPhoneId;
                        return (
                          <PressableScale
                            key={entry.id}
                            onPress={() =>
                              setContact((previous) =>
                                previous ? { ...previous, selectedPhoneId: entry.id } : previous
                              )
                            }
                            haptic="selection"
                            accessibilityRole="button"
                            accessibilityLabel={entry.number}
                            accessibilityState={{ selected }}
                            style={{
                              paddingHorizontal: spacing.md,
                              paddingVertical: spacing.sm,
                              borderRadius: radii.pill,
                              borderWidth: 1,
                              borderColor: selected ? theme.primary : theme.border,
                              backgroundColor: selected ? theme.primarySoft : theme.canvas,
                            }}
                          >
                            <ThemedText
                              variant="caption"
                              translate={false}
                              style={{
                                color: selected ? theme.primary : theme.textSecondary,
                                fontWeight: "600",
                              }}
                            >
                              {entry.number}
                            </ThemedText>
                          </PressableScale>
                        );
                      })}
                    </View>
                  </View>
                ) : null}
              </View>
            ) : (
              <View style={{ gap: spacing.md }}>
                <PrimaryButton
                  label={tr("Pick from contacts")}
                  icon="people-outline"
                  variant="secondary"
                  onPress={() => void handlePickContact()}
                  loading={picking}
                />

                <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                  <View style={{ flex: 1, height: 1, backgroundColor: theme.separator }} />
                  <ThemedText variant="caption" tone="tertiary">
                    {tr("Manual entry")}
                  </ThemedText>
                  <View style={{ flex: 1, height: 1, backgroundColor: theme.separator }} />
                </View>

                <TextInput
                  value={manualName}
                  onChangeText={setManualName}
                  placeholder={tr("Recipient name")}
                  placeholderTextColor={theme.textQuaternary}
                  accessibilityLabel={tr("Recipient name")}
                  autoCapitalize="words"
                  autoCorrect={false}
                  style={inputStyle}
                />

                <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
                  <PressableScale
                    onPress={() => setCountryModalOpen(true)}
                    haptic="selection"
                    accessibilityRole="button"
                    accessibilityLabel={`${tr("Country code")}: ${currentCountry.code}`}
                    style={{
                      height: 48,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 4,
                      paddingHorizontal: spacing.md,
                      borderRadius: radii.md,
                      borderWidth: 1,
                      borderColor: theme.border,
                      backgroundColor: theme.surfaceAlt,
                    }}
                  >
                    <ThemedText variant="bodySm" translate={false} style={{ fontWeight: "700" }}>
                      {currentCountry.code}
                    </ThemedText>
                    <AppIcon name="chevron-down" size={14} color={theme.textTertiary} />
                  </PressableScale>

                  <TextInput
                    value={phoneNumber}
                    onChangeText={(text) => setPhoneNumber(text.replace(/\D/g, ""))}
                    placeholder={tr("Phone number")}
                    placeholderTextColor={theme.textQuaternary}
                    accessibilityLabel={tr("Phone number")}
                    keyboardType="phone-pad"
                    maxLength={15}
                    style={[inputStyle, { flex: 1 }]}
                  />
                </View>
              </View>
            )}
          </View>

          {/* Platform */}
          <View style={cardStyle}>
            <ThemedText variant="overline" tone="secondary" style={sectionLabelStyle}>
              {tr("Platform")}
            </ThemedText>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                backgroundColor: theme.surfaceAlt,
                borderRadius: radii.md,
                borderWidth: 1,
                borderColor: theme.borderSubtle,
                padding: 4,
                gap: 4,
              }}
            >
              {PLATFORM_OPTIONS.map((option) => {
                const selected = platform === option.key;
                return (
                  <PressableScale
                    key={option.key}
                    onPress={() => setPlatform(option.key)}
                    haptic="selection"
                    accessibilityRole="button"
                    accessibilityLabel={tr(option.label)}
                    accessibilityState={{ selected }}
                    pressedScale={0.97}
                    style={{
                      flex: 1,
                      height: 42,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 6,
                      borderRadius: radii.sm + 2,
                      backgroundColor: selected ? theme.surface : "transparent",
                      ...(selected ? shadows.sm : null),
                    }}
                  >
                    <AppIcon
                      name={option.icon}
                      size={17}
                      color={selected ? theme.primary : theme.textTertiary}
                    />
                    <ThemedText
                      variant="bodySm"
                      style={{
                        color: selected ? theme.primary : theme.textSecondary,
                        fontWeight: "600",
                      }}
                    >
                      {option.label}
                    </ThemedText>
                  </PressableScale>
                );
              })}
            </View>
          </View>

          {/* Invitation message */}
          <View style={cardStyle}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: spacing.sm,
                minHeight: 22,
              }}
            >
              <ThemedText variant="overline" tone="secondary" style={sectionLabelStyle}>
                {tr("Invitation message")}
              </ThemedText>
              {messageEdited ? (
                <PressableScale
                  onPress={resetMessage}
                  haptic="selection"
                  accessibilityRole="button"
                  accessibilityLabel={tr("Reset to default")}
                  style={{ paddingVertical: 2, paddingHorizontal: 4 }}
                >
                  <ThemedText
                    variant="caption"
                    style={{ color: theme.primary, fontWeight: "600" }}
                  >
                    {tr("Reset to default")}
                  </ThemedText>
                </PressableScale>
              ) : null}
            </View>

            <TextInput
              value={body}
              onChangeText={(text) => {
                setBody(text);
                setMessageEdited(true);
              }}
              multiline
              placeholder={tr("Invitation message")}
              placeholderTextColor={theme.textQuaternary}
              accessibilityLabel={tr("Invitation message")}
              style={messageInputStyle}
            />

            <View style={{ gap: spacing.sm }}>
              {storeLinks.map((link) => (
                <View
                  key={link.key}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: spacing.sm,
                    borderRadius: radii.md,
                    borderWidth: 1,
                    borderColor: theme.borderSubtle,
                    backgroundColor: theme.surfaceAlt,
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.sm,
                  }}
                >
                  <AppIcon name={link.icon} size={16} color={theme.textSecondary} />
                  <View style={{ flex: 1, gap: 1 }}>
                    <ThemedText variant="caption" tone="secondary">
                      {link.label}
                    </ThemedText>
                    <ThemedText
                      variant="caption"
                      translate={false}
                      selectable
                      style={{ color: theme.primary }}
                    >
                      {link.url}
                    </ThemedText>
                  </View>
                </View>
              ))}
            </View>
          </View>

          {/* Sharing actions */}
          <View style={{ gap: spacing.sm }}>
            <ThemedText
              variant="overline"
              tone="secondary"
              style={[sectionLabelStyle, { marginLeft: 4 }]}
            >
              {tr("Send invitation")}
            </ThemedText>

            <View style={{ flexDirection: "row", gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <PrimaryButton
                  label={tr("Send SMS")}
                  icon="chatbubble-outline"
                  onPress={() => void handleSendSMS()}
                  loading={sending}
                />
              </View>
              <PressableScale
                onPress={() => void handleWhatsApp()}
                haptic="light"
                accessibilityRole="button"
                accessibilityLabel={tr("WhatsApp")}
                pressedScale={0.985}
                pressedOpacity={0.94}
                style={{
                  flex: 1,
                  height: 48,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: spacing.sm,
                  paddingHorizontal: spacing.md,
                  borderRadius: radii.md,
                  borderWidth: 1,
                  borderColor: "rgba(37, 211, 102, 0.35)",
                  backgroundColor: "rgba(37, 211, 102, 0.12)",
                }}
              >
                <AppIcon name="logo-whatsapp" size={18} color="#25D366" />
                <ThemedText variant="button" translate={false} style={{ color: theme.textPrimary }}>
                  {tr("WhatsApp")}
                </ThemedText>
              </PressableScale>
            </View>

            <View style={{ flexDirection: "row", gap: spacing.sm }}>
              <View style={{ flex: 1 }}>
                <PrimaryButton
                  label={tr("Share")}
                  accessibilityLabel={tr("System share")}
                  icon="share-outline"
                  variant="secondary"
                  onPress={() => void handleSystemShare()}
                />
              </View>
              <View style={{ flex: 1 }}>
                <PrimaryButton
                  label={copied ? tr("Copied") : tr("Copy")}
                  accessibilityLabel={tr("Copy invitation")}
                  icon={copied ? "checkmark" : "copy-outline"}
                  variant="secondary"
                  onPress={() => void handleCopy()}
                />
              </View>
            </View>
          </View>

          <ThemedText
            variant="footnote"
            tone="tertiary"
            align="center"
            style={{ marginTop: spacing.xs }}
          >
            {tr("Contacts stay on this device. Nothing is sent automatically.")}
          </ThemedText>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Country code sheet */}
      <Modal
        visible={countryModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setCountryModalOpen(false)}
      >
        <Pressable
          style={{
            flex: 1,
            backgroundColor: theme.overlay,
            justifyContent: "flex-end",
          }}
          onPress={() => setCountryModalOpen(false)}
          accessibilityLabel={tr("Cancel")}
        >
          <Pressable
            onPress={() => {}}
            style={{
              backgroundColor: theme.surface,
              borderTopLeftRadius: radii.xl,
              borderTopRightRadius: radii.xl,
              paddingTop: spacing.sm,
              paddingBottom: spacing.lg + insets.bottom,
              maxHeight: "72%",
              ...shadows.lg,
            }}
          >
            <View style={{ alignItems: "center", paddingBottom: spacing.sm }}>
              <View
                style={{
                  width: 36,
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: theme.border,
                }}
              />
            </View>
            <ThemedText
              variant="title3"
              style={{ paddingHorizontal: spacing.gutter, marginBottom: spacing.sm }}
            >
              {tr("Country code")}
            </ThemedText>
            <ScrollView showsVerticalScrollIndicator={false}>
              {COUNTRIES.map((country) => {
                const selected = country.code === countryCode;
                return (
                  <PressableScale
                    key={country.code}
                    onPress={() => {
                      setCountryCode(country.code);
                      setCountryModalOpen(false);
                    }}
                    haptic="selection"
                    accessibilityRole="button"
                    accessibilityLabel={`${tr(country.name)} ${country.code}`}
                    accessibilityState={{ selected }}
                    style={{
                      minHeight: 48,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: spacing.md,
                      paddingHorizontal: spacing.gutter,
                      paddingVertical: spacing.sm,
                      backgroundColor: selected ? theme.primarySoft : "transparent",
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <ThemedText variant="bodySm" style={{ fontWeight: "600" }}>
                        {tr(country.name)}
                      </ThemedText>
                    </View>
                    <ThemedText
                      variant="bodySm"
                      translate={false}
                      style={{ color: selected ? theme.primary : theme.textSecondary }}
                    >
                      {country.code}
                    </ThemedText>
                    <View style={{ width: 20, alignItems: "center" }}>
                      {selected ? (
                        <AppIcon name="checkmark" size={18} color={theme.primary} />
                      ) : null}
                    </View>
                  </PressableScale>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

/**
 * Pure logic for the Admin "Invite Customers" screen.
 *
 * Kept free of React Native imports so it can be unit-tested with Node.
 * Contacts are processed on-device only. Nothing here sends anything.
 */

export type PlatformChoice = "both" | "ios" | "android";

export type StoreLinkIcon = "logo-apple" | "logo-android";
export type PlatformIcon = StoreLinkIcon | "apps-outline";

export const IOS_STORE_URL =
  "https://apps.apple.com/us/app/tunsiska-mega-services/id6765942795";
export const ANDROID_STORE_URL =
  "https://play.google.com/store/apps/details?id=com.alcatrazdev.tunisiskaservices";

export const PLATFORM_OPTIONS: {
  key: PlatformChoice;
  label: string;
  icon: PlatformIcon;
}[] = [
  { key: "ios", label: "iPhone", icon: "logo-apple" },
  { key: "android", label: "Android", icon: "logo-android" },
  { key: "both", label: "Both", icon: "apps-outline" },
];

export type CountryOption = { code: string; name: string };

export const COUNTRIES: CountryOption[] = [
  { code: "+46", name: "Sweden" },
  { code: "+216", name: "Tunisia" },
  { code: "+1", name: "USA/Canada" },
  { code: "+44", name: "United Kingdom" },
  { code: "+49", name: "Germany" },
  { code: "+33", name: "France" },
  { code: "+39", name: "Italy" },
  { code: "+34", name: "Spain" },
  { code: "+31", name: "Netherlands" },
  { code: "+32", name: "Belgium" },
  { code: "+41", name: "Switzerland" },
  { code: "+43", name: "Austria" },
  { code: "+45", name: "Denmark" },
  { code: "+47", name: "Norway" },
  { code: "+358", name: "Finland" },
];

export type PhoneEntry = { id: string; number: string; label: string };

export type ContactRecipient = {
  name: string;
  avatarUri: string | null;
  phones: PhoneEntry[];
  selectedPhoneId: string;
};

export type ContactDetailsLike = {
  fullName?: string | null;
  givenName?: string | null;
  familyName?: string | null;
  thumbnail?: string | null;
  image?: string | null;
  phones?: Array<{
    id?: string | null;
    number?: string | null;
    label?: string | null;
  }> | null;
};

export function normalizePhone(raw: string): string {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return "";
  if (trimmed.startsWith("+")) return `+${digits}`;
  if (digits.startsWith("00")) return `+${digits.slice(2)}`;
  return digits;
}

export function buildManualPhone(countryCode: string, input: string): string {
  const digits = input.replace(/\D/g, "");
  return digits ? `${countryCode}${digits}` : "";
}

export function isValidPhone(phone: string): boolean {
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}

export function hasContactsAccess(
  permission: { status?: string | null } | null | undefined
): boolean {
  return permission?.status === "granted";
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function mapContactDetails(details: ContactDetailsLike): ContactRecipient {
  const fullName = (details.fullName || "").trim();
  const composed = [details.givenName, details.familyName]
    .filter(Boolean)
    .join(" ")
    .trim();
  const name = fullName || composed;

  const phoneEntries: PhoneEntry[] = [];
  const seen = new Set<string>();
  const rawPhones = Array.isArray(details.phones) ? details.phones : [];
  rawPhones.forEach((entry, index) => {
    const raw = (entry?.number || "").trim();
    if (!raw) return;
    const normalized = normalizePhone(raw);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    phoneEntries.push({
      id: entry.id || `phone-${index}`,
      number: normalized,
      label: entry.label || "",
    });
  });

  return {
    name,
    avatarUri: details.thumbnail || details.image || null,
    phones: phoneEntries,
    selectedPhoneId: phoneEntries[0]?.id || "",
  };
}

export function buildDefaultInviteBody(
  name: string,
  tr: (text: string) => string
): string {
  const recipient = name.trim();
  const hi = tr("Hi");
  const greeting = recipient ? `${hi} ${recipient}, ` : `${hi}, `;
  const intro = tr(
    "download Tunisiska Mega Services to book transport between Sweden and Tunisia."
  );
  return `${greeting}${intro}`;
}

export function getStoreLinks(
  platform: PlatformChoice,
  tr: (text: string) => string
): { key: string; icon: StoreLinkIcon; label: string; url: string }[] {
  const links: { key: string; icon: StoreLinkIcon; label: string; url: string }[] = [];
  if (platform === "both" || platform === "ios") {
    links.push({
      key: "ios",
      icon: "logo-apple",
      label: tr("iPhone"),
      url: IOS_STORE_URL,
    });
  }
  if (platform === "both" || platform === "android") {
    links.push({
      key: "android",
      icon: "logo-android",
      label: tr("Android"),
      url: ANDROID_STORE_URL,
    });
  }
  return links;
}

export function buildInviteMessage(
  body: string,
  platform: PlatformChoice,
  tr: (text: string) => string
): string {
  const links = getStoreLinks(platform, tr).map((link) => `${link.label}: ${link.url}`);
  const trimmedBody = body.trim();
  return links.length ? `${trimmedBody}\n\n${links.join("\n")}` : trimmedBody;
}

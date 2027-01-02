import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ANDROID_STORE_URL,
  IOS_STORE_URL,
  PLATFORM_OPTIONS,
  buildDefaultInviteBody,
  buildInviteMessage,
  buildManualPhone,
  getInitials,
  getStoreLinks,
  hasContactsAccess,
  isValidPhone,
  mapContactDetails,
  normalizePhone,
} from "../../app/utils/inviteCustomers.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const screenSource = fs.readFileSync(
  path.join(root, "app/(home)/profile/admin-invite-customers/index.tsx"),
  "utf8"
);
const profileLayoutSource = fs.readFileSync(
  path.join(root, "app/(home)/profile/_layout.tsx"),
  "utf8"
);
const translationSource = fs.readFileSync(
  path.join(root, "app/hooks/useTranslation.ts"),
  "utf8"
);

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.log(`  FAIL  ${name}: ${error.message}`);
  }
}

const tr = (text) => text;

console.log("Contact phone normalization");

test("keeps international + prefix and strips spaces", () => {
  assert.equal(normalizePhone("+46 70 123 45 67"), "+46701234567");
});

test("converts 00 prefix to +", () => {
  assert.equal(normalizePhone("0046 70 123 45 67"), "+46701234567");
});

test("keeps local number digits without +", () => {
  assert.equal(normalizePhone("070-123 45 67"), "0701234567");
});

test("returns empty for text without digits", () => {
  assert.equal(normalizePhone("no number"), "");
  assert.equal(normalizePhone("   "), "");
});

console.log("Manual entry");

test("builds international phone from country code and digits", () => {
  assert.equal(buildManualPhone("+46", "701234567"), "+46701234567");
  assert.equal(buildManualPhone("+216", "20 123 456"), "+21620123456");
});

test("returns empty when manual input is empty", () => {
  assert.equal(buildManualPhone("+46", ""), "");
  assert.equal(buildManualPhone("+46", "abc"), "");
});

test("validates phone length range 7-15 digits", () => {
  assert.equal(isValidPhone("+46701234567"), true);
  assert.equal(isValidPhone("123456"), false);
  assert.equal(isValidPhone("1234567"), true);
  assert.equal(isValidPhone("123456789012345"), true);
  assert.equal(isValidPhone("1234567890123456"), false);
  assert.equal(isValidPhone(""), false);
});

console.log("Contacts permission distinction");

test("granted status allows contact picker", () => {
  assert.equal(hasContactsAccess({ status: "granted" }), true);
  assert.equal(hasContactsAccess({ status: "granted", accessPrivileges: "limited" }), true);
  assert.equal(hasContactsAccess({ status: "granted", accessPrivileges: "all" }), true);
});

test("denied, undetermined and missing status are treated as no access", () => {
  assert.equal(hasContactsAccess({ status: "denied" }), false);
  assert.equal(hasContactsAccess({ status: "undetermined" }), false);
  assert.equal(hasContactsAccess(null), false);
  assert.equal(hasContactsAccess(undefined), false);
});

console.log("Contact details mapping (on-device)");

test("uses fullName and keeps multiple phone numbers", () => {
  const mapped = mapContactDetails({
    fullName: "Anna Svensson",
    givenName: "Anna",
    familyName: "Svensson",
    thumbnail: "file://thumb.jpg",
    phones: [
      { id: "p1", label: "mobile", number: "+46 70 123 45 67" },
      { id: "p2", label: "home", number: "+46 8 123 456 78" },
      { id: "p3", label: "mobile", number: "+46701234567" },
      { id: "p4", label: "work", number: "" },
    ],
  });
  assert.equal(mapped.name, "Anna Svensson");
  assert.equal(mapped.avatarUri, "file://thumb.jpg");
  assert.equal(mapped.phones.length, 2);
  assert.deepEqual(mapped.phones.map((p) => p.number), [
    "+46701234567",
    "+46812345678",
  ]);
  assert.equal(mapped.phones[0].id, "p1");
  assert.equal(mapped.selectedPhoneId, "p1");
});

test("falls back to given + family name and image avatar", () => {
  const mapped = mapContactDetails({
    fullName: "",
    givenName: "Ali",
    familyName: "Ben Salah",
    thumbnail: "",
    image: "file://image.jpg",
    phones: [{ id: "a", number: "+216 20 123 456" }],
  });
  assert.equal(mapped.name, "Ali Ben Salah");
  assert.equal(mapped.avatarUri, "file://image.jpg");
  assert.equal(mapped.phones.length, 1);
  assert.equal(mapped.phones[0].number, "+21620123456");
});

test("contact without phone numbers yields an empty list", () => {
  const mapped = mapContactDetails({ fullName: "No Phone", phones: [] });
  assert.equal(mapped.phones.length, 0);
  assert.equal(mapped.selectedPhoneId, "");
  assert.equal(mapped.avatarUri, null);
});

test("contact without a name still maps phone numbers", () => {
  const mapped = mapContactDetails({
    phones: [{ id: "x", number: "0701234567" }],
  });
  assert.equal(mapped.name, "");
  assert.equal(mapped.phones.length, 1);
});

test("initials fallback", () => {
  assert.equal(getInitials("Anna Svensson"), "AS");
  assert.equal(getInitials("Anna"), "AN");
  assert.equal(getInitials(""), "?");
});

console.log("Platform selection and official store links");

test("both platforms are the default option and use recognized icons", () => {
  assert.equal(PLATFORM_OPTIONS.find((o) => o.key === "both")?.label, "Both");
  assert.deepEqual(
    PLATFORM_OPTIONS.map((o) => o.icon),
    ["logo-apple", "logo-android", "apps-outline"]
  );
});

test("getStoreLinks includes only the selected platforms", () => {
  assert.deepEqual(
    getStoreLinks("both", tr).map((l) => l.key),
    ["ios", "android"]
  );
  assert.deepEqual(
    getStoreLinks("ios", tr).map((l) => l.key),
    ["ios"]
  );
  assert.deepEqual(
    getStoreLinks("android", tr).map((l) => l.key),
    ["android"]
  );
});

test("store URLs are the official direct links", () => {
  assert.equal(
    IOS_STORE_URL,
    "https://apps.apple.com/us/app/tunsiska-mega-services/id6765942795"
  );
  assert.equal(
    ANDROID_STORE_URL,
    "https://play.google.com/store/apps/details?id=com.alcatrazdev.tunisiskaservices"
  );
});

test("invite message personalizes greeting and appends selected links", () => {
  const body = buildDefaultInviteBody("Anna Svensson", tr);
  assert.match(body, /^Hi Anna Svensson, /);
  const both = buildInviteMessage(body, "both", tr);
  assert.match(both, /iPhone: https:\/\/apps\.apple\.com\/us\/app\/tunsiska-mega-services\/id6765942795/);
  assert.match(both, /Android: https:\/\/play\.google\.com\/store\/apps\/details\?id=com\.alcatrazdev\.tunisiskaservices/);

  const iosOnly = buildInviteMessage(body, "ios", tr);
  assert.ok(iosOnly.includes(IOS_STORE_URL));
  assert.ok(!iosOnly.includes(ANDROID_STORE_URL));

  const androidOnly = buildInviteMessage(body, "android", tr);
  assert.ok(androidOnly.includes(ANDROID_STORE_URL));
  assert.ok(!androidOnly.includes(IOS_STORE_URL));
});

test("empty recipient name gives neutral greeting", () => {
  const body = buildDefaultInviteBody("", tr);
  assert.match(body, /^Hi, /);
});

test("edited body is preserved and still gets current platform links", () => {
  const custom = buildInviteMessage("Custom text for a friend", "android", tr);
  assert.match(custom, /^Custom text for a friend/);
  assert.ok(custom.includes(ANDROID_STORE_URL));
  assert.ok(!custom.includes(IOS_STORE_URL));
});

console.log("Localized copy for en / sv / ar");

const NEW_KEYS = [
  "Recipient",
  "Pick from contacts",
  "Change",
  "Remove",
  "Select number",
  "Could not open contacts",
  "Allow contacts access in Settings to pick a contact.",
  "Close Contacts and try again, or enter the number manually.",
  "Open Settings",
  "Cancel",
  "This contact has no phone number. Enter a number manually.",
  "Add a recipient first.",
  "Enter a valid phone number.",
  "Send invitation",
  "Copy invitation",
  "Could not share the invitation. Try again.",
  "Could not copy the message. Try again.",
  "Contacts stay on this device. Nothing is sent automatically.",
  "WhatsApp",
  "Share",
  "Copy",
  "Sweden",
  "Tunisia",
  "USA/Canada",
  "United Kingdom",
  "Germany",
  "France",
  "Italy",
  "Spain",
  "Netherlands",
  "Belgium",
  "Switzerland",
  "Austria",
  "Denmark",
  "Norway",
  "Finland",
];

const EXISTING_KEYS = [
  "Invite Customers",
  "Invite customers to download the app",
  "Manual entry",
  "Recipient name",
  "Country code",
  "Phone number",
  "Invitation message",
  "Platform",
  "Both",
  "iPhone",
  "Android",
  "Send SMS",
  "Share on WhatsApp",
  "System share",
  "Reset to default",
  "No phone number",
  "Invalid phone number",
  "SMS is not available on this device.",
  "WhatsApp is not available.",
  "Contact permission denied.",
  "Message copied.",
  "Copied",
  "Customer",
  "Hi",
  "download Tunisiska Mega Services to book transport between Sweden and Tunisia.",
];

test("every invite text has en, sv and ar translations", () => {
  const missing = [];
  for (const key of [...NEW_KEYS, ...EXISTING_KEYS]) {
    const quoted = `"${key}":`;
    const bare = `${key}:`;
    const line = translationSource
      .split("\n")
      .find((entry) => entry.includes(quoted) || entry.trimStart().startsWith(bare));
    if (!line || !line.includes("en:") || !line.includes("sv:") || !line.includes("ar:")) {
      missing.push(key);
    }
  }
  assert.deepEqual(missing, []);
});

console.log("Security and API invariants");

test("screen uses the class-based Contact API, not the deprecated legacy export", () => {
  assert.ok(screenSource.includes("Contact.presentPicker()"));
  assert.ok(screenSource.includes("picked.getDetails(CONTACT_FIELDS)"));
  assert.ok(!/presentContactPickerAsync\s*\(/.test(screenSource));
  assert.ok(!/from\s+["']expo-contacts\/legacy["']/.test(screenSource));
});

test("contacts are processed on-device only and never sent to a backend", () => {
  assert.ok(!/\bfetch\s*\(/.test(screenSource));
  assert.ok(!/axios|sanityClient|XMLHttpRequest/.test(screenSource));
  assert.ok(!/fetch\s*\(/.test(fs.readFileSync(path.join(root, "app/utils/inviteCustomers.ts"), "utf8")));
});

test("no automatic invitation sending on mount", () => {
  assert.ok(screenSource.includes("SMS.sendSMSAsync([phone], fullMessage)"));
  assert.ok(screenSource.includes('onPress={() => void handleSendSMS()}'));
  assert.ok(screenSource.includes('onPress={() => void handleWhatsApp()}'));
  const mountEffect = screenSource.slice(
    screenSource.indexOf("useEffect(() => {\n    if (!loading && !isAdmin)"),
    screenSource.indexOf("const recipientName")
  );
  assert.ok(!/sendSMSAsync|openURL|Share\.share/.test(mountEffect));
});

test("admin guard and route protection are present", () => {
  assert.ok(screenSource.includes("useAdminAccess"));
  assert.ok(screenSource.includes('router.replace("/(tabs)/profile")'));
  assert.ok(profileLayoutSource.includes('"admin-invite-customers"'));
});

test("error alerts are localized and never show raw error objects", () => {
  assert.ok(!screenSource.includes("String(e)"));
  assert.ok(!screenSource.includes("String(error)"));
  const alertCalls = screenSource.match(/showAlert\([\s\S]*?\);/g) || [];
  assert.ok(alertCalls.length > 0);
  for (const call of alertCalls) {
    assert.ok(call.includes("tr("), `alert must use localized text: ${call.slice(0, 80)}`);
  }
});

test("WhatsApp and SMS composition use only draft URLs and never auto-send", () => {
  assert.ok(screenSource.includes("whatsapp://send?phone="));
  assert.ok(screenSource.includes("https://wa.me/"));
  assert.ok(screenSource.includes("SMS.isAvailableAsync()"));
});

console.log("");
if (failures.length) {
  console.error(`Invite customers tests: ${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`Invite customers tests: ${passed} passed, 0 failed`);

import React from "react";
import { TouchableOpacity, View, ActivityIndicator, Alert } from "react-native";
import { useAuth, useOAuth, useUser } from "@clerk/clerk-expo";
import { useRouter } from "expo-router";
import { useWarmUpBrowser } from "../hooks/useWarmUpBrowser";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { Ionicons } from "@expo/vector-icons";
import AppIcon from "@/app/components/ui/AppIcon";
import { useTheme } from "../context/ThemeContext";
import { AutoText } from "./ui/AutoText";
import { showAlert } from "../utils/showAlert";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { registerForPushNotificationsAsync } from "../hooks/usePushNotifications";
import { createNewUser } from "../hooks/useQuery";
import { ensureServerUserProfile } from "../services/userProfileApi";
import { nativeNotifyAPI } from "../services/nativeNotifyApi";
import { getCanonicalUserId } from "../utils/clerkUser";

WebBrowser.maybeCompleteAuthSession();

type Props = {
  setUserProfile: (data: any) => void;
  forceDark?: boolean;
};

export default function AppleSignInButton({ setUserProfile, forceDark }: Props) {
  useWarmUpBrowser();
  const { user, isLoaded } = useUser();
  const { getToken } = useAuth();
  const router = useRouter();
  const { startOAuthFlow } = useOAuth({ strategy: "oauth_apple" });
  const [loading, setLoading] = React.useState(false);

  const { resolvedTheme } = useTheme();
  const isDark = forceDark !== undefined ? forceDark : resolvedTheme === "dark";

  const updateUserMetadata = async (
    userId: string,
    email: string,
    firstName?: string,
    lastName?: string,
    imageUrl?: string,
    address?: string,
    city?: string,
    postalCode?: string,
    country?: string,
    phoneNumber?: string
  ) => {
    try {
      if (!user) return;

      const existingMeta = (user.unsafeMetadata ?? {}) as Record<string, unknown>;
      const canonicalId = getCanonicalUserId(user) || userId;
      const updatedMetadata = {
        ...existingMeta,
        membershipTier: existingMeta.membershipTier || "Standardmedlem",
        shipmentsCompleted: existingMeta.shipmentsCompleted ?? 0,
        ongoingShipments: existingMeta.ongoingShipments ?? 0,
        points: typeof existingMeta.points === "number" ? existingMeta.points : 100,
        defaultLanguage: existingMeta.defaultLanguage || "Svenska",
        country: country || (existingMeta.country as string) || "Sverige",
        referralCode: existingMeta.referralCode || canonicalId,
        signUpMethod: existingMeta.signUpMethod || "apple",
        appleProfile: {
          givenName: firstName,
          familyName: lastName,
          email,
        },
        ...(address !== undefined ? { address } : {}),
        ...(city !== undefined ? { city } : {}),
        ...(postalCode !== undefined ? { postalCode } : {}),
        ...(phoneNumber !== undefined ? { phoneNumber } : {}),
      };

      await user.update({ unsafeMetadata: updatedMetadata });

      setUserProfile({
        firstName: firstName || user.firstName || "",
        lastName: lastName || user.lastName || "",
        email,
        phoneNumber: phoneNumber || user.phoneNumbers[0]?.phoneNumber || "",
        address: updatedMetadata.address || "",
        city: updatedMetadata.city || "",
        postalCode: updatedMetadata.postalCode || "",
        country: updatedMetadata.country || "",
        imageUrl: imageUrl || user.imageUrl || "",
      });

      await AsyncStorage.setItem(`userEmail_${userId}`, email);

      await showAlert("Sparad", "Din Apple-profil har uppdaterats!");
    } catch (error) {
      console.error("❌ Error updating Clerk metadata:", error);
      showAlert("Error", "Kunde inte uppdatera Apple-profilen");
    }
  };

  const onPress = React.useCallback(async () => {
    if (!isLoaded) return;

    WebBrowser.maybeCompleteAuthSession();
    setLoading(true);
    try {
      const { createdSessionId, signUp, setActive } = await startOAuthFlow({
        redirectUrl: Linking.createURL("/oauth-native-callback", { scheme: "tunisiska-mega-service" }),
      });

      if (createdSessionId) {
        // @ts-ignore
        await setActive({ session: createdSessionId });
        await new Promise((resolve) => setTimeout(resolve, 1000));

        if (signUp && signUp.status === "complete") {
          // New user
          await updateUserMetadata(
            signUp.createdUserId as string,
            signUp.emailAddress as string,
            signUp.firstName as string,
            signUp.lastName as string
          );
        } else if (user) {
          await updateUserMetadata(
            user.id,
            user.emailAddresses[0]?.emailAddress || "",
            user.firstName || "",
            user.lastName || ""
          );
        }

        if (user && user?.emailAddresses[0]?.emailAddress) {
          const canonicalId = getCanonicalUserId(user);
          let profileReady = false;
          try {
            await ensureServerUserProfile(getToken);
            profileReady = true;
          } catch (profileError: any) {
            console.warn("Profile ensure after Apple sign-in failed:", profileError);
            if (profileError?.code === "recovery_required") {
              await showAlert(
                "Account recovery needed",
                "This Apple sign-in uses Hide My Email. If you used Tunisiska before, recover your existing account. If you are new, create a new profile.",
                [
                  {
                    text: "Recover existing account",
                    onPress: () => router.push("/recovery" as any),
                  },
                  {
                    text: "I am new — create a new profile",
                    onPress: () => {
                      void (async () => {
                        try {
                          await ensureServerUserProfile(getToken, { newRelayAccount: true });
                          router.replace("/" as any);
                        } catch (newError: any) {
                          await showAlert(
                            "Account recovery needed",
                            newError?.message || "Could not create a new profile.",
                          );
                        }
                      })();
                    },
                  },
                ],
              );
            } else if (profileError?.code === "owner_assisted_required") {
              await showAlert(
                "Account recovery needed",
                "This account needs owner-assisted recovery. Contact support.",
                [
                  {
                    text: "Open Account Recovery",
                    onPress: () => router.push("/recovery" as any),
                  },
                ],
              );
            } else {
              await showAlert("Error", profileError?.message || "Could not load your profile.");
            }
          }
          if (!profileReady) return;
          const token = await registerForPushNotificationsAsync();
          const data = await createNewUser({
            name: user.firstName || "",
            email: user.emailAddresses[0]?.emailAddress || "",
            clerkId: canonicalId,
            clerkProdId: user.id,
            pushToken: token,
          });
          console.log(data);

          // Send welcome notification
          try {
            const result = await nativeNotifyAPI.sendNotification({
              title: "Välkommen till Tunisiska Mega Service !",
              message: "Tack för att du registrerade dig! Utforska våra tjänster och börja boka.",
              subID: canonicalId,
              pushData: {
                type: "welcome",
                userId: canonicalId,
                timestamp: new Date().toISOString(),
              }
            });
            console.log("✅ Welcome notification result:", result);
            if (result.success) {
              console.log("✅ Welcome notification sent to user:", user.id);
            } else {
              console.warn("⚠️ Welcome notification failed:", result.error);
            }
          } catch (error) {
            console.warn("⚠️ Failed to send welcome notification:", error);
          }

          return data;
        }
      }
    } catch (err: any) {
      console.error("OAuth error:", err);
      await showAlert(
        "Error",
        err.errors?.[0]?.message || "Failed to sign in with Apple"
      );
    } finally {
      setLoading(false);
    }
  }, [isLoaded, user]);

  return (
    <TouchableOpacity
      className={`flex-row items-center justify-center rounded-full  px-4 py-3 shadow-lg ${isDark ? "bg-light-card" : " bg-dark-card"
        }`}
      onPress={onPress}
      disabled={loading}
      activeOpacity={0.8}
    >
      {loading ? (
        <ActivityIndicator size="small" color={isDark ? "black" : "white"} />
      ) : (
        <>
          <AppIcon
            name="logo-apple"
            size={20}
            color={isDark ? "black" : "white"}
            style={{ marginRight: 8 }}
          />

          <AutoText
            className={`font-medium ${isDark ? "text-dark" : "text-light"}`}
          >
            Fortsätt med Apple
          </AutoText>
        </>
      )}
    </TouchableOpacity>
  );
}

import { currentDateLocale } from "@/app/lib/time";
import React, { useEffect, useState, useCallback, useRef } from "react";
import {
  View,
  TouchableOpacity,
  ScrollView,
  Alert,
  ActivityIndicator,
  Share,
} from "react-native";
import { useAuth, useUser } from "@clerk/clerk-expo";
import { getCanonicalUserId } from "@/app/utils/clerkUser";
import { pointsApi } from "@/app/services/pointsApi";
import { Ionicons } from "@expo/vector-icons";
import AppIcon from "@/app/components/ui/AppIcon";
import PrimaryButton from "@/app/components/ui/PrimaryButton";
import ScreenHeader from "@/app/components/ui/ScreenHeader";
import { useRouter } from "expo-router";
import { useTheme } from "@/app/context/ThemeContext";
import { useThemeColors } from "@/app/theme";
import { SafeAreaView } from "react-native-safe-area-context";
import Animated, { FadeInDown, FadeInUp } from "react-native-reanimated";
import { LinearGradient } from "expo-linear-gradient";
import { getPremiumGradient } from "@/app/utils/getPremiumGradient";
import { AutoText } from "@/app/components/ui/AutoText";
import Input from "@/app/components/ui/Input";
import { useLanguage } from "@/app/hooks/useLanguage";
import { useTranslationText } from "@/app/hooks/useTranslation";
import { showAlert } from "@/app/utils/showAlert";
import { nativeNotifyAPI } from "@/app/services/nativeNotifyApi";
import Constants from "expo-constants";

interface Referral {
  id: string;
  clerkId: string;
  name: string;
  joinedAt: string;
  status: "pending" | "completed" | "active";
  pointsEarned: number;
}

interface UserMetadata {
  referralCode?: string;
  referralBy?: string;
  referrals?: Referral[];
  points?: number;
}

interface Stats {
  totalPoints: number;
  referralPoints: number;
  totalReferrals: number;
  completedReferrals: number;
  pendingReferrals: number;
  activeReferrals: number;
}

export default function ReferralUsers() {
  const { language } = useLanguage();
  const referralCodeHint = useTranslationText("Ange referral-koden", language);
  const { user, isLoaded } = useUser();
  const { getToken } = useAuth();
  const canonicalId = getCanonicalUserId(user);
  const userRef = useRef(user);
  const getTokenRef = useRef(getToken);
  userRef.current = user;
  getTokenRef.current = getToken;
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const theme = useThemeColors();
  const router = useRouter();

  const [activeTab, setActiveTab] = useState<"code" | "users" | "add-referral">(
    "code"
  );
  const [referrals, setReferrals] = useState<Referral[]>([]);
  const [stats, setStats] = useState<Stats>({
    totalPoints: 0,
    referralPoints: 0,
    totalReferrals: 0,
    completedReferrals: 0,
    pendingReferrals: 0,
    activeReferrals: 0,
  });

  const tabs = [
    { key: "code", label: "Din Kod", icon: "key-outline" },
    {
      key: "users",
      label: `Användare (${stats.totalReferrals})`,
      icon: "people-outline",
    },
    { key: "add-referral", label: "Lägg till kod", icon: "person-add-outline" },
  ];
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [referralCode, setReferralCode] = useState("");
  const [usedReferralCode, setUsedReferralCode] = useState("");
  const [inputReferralCode, setInputReferralCode] = useState("");
  const [isProcessingReferral, setIsProcessingReferral] = useState(false);

  // Generate the referral code from the stable canonical user ID.
  const getOrCreateReferralCode = async (): Promise<string> => {
    const currentUser = userRef.current;
    if (!currentUser) throw new Error("User not available");
    const metadata = currentUser.unsafeMetadata as UserMetadata;
    if (metadata?.referralCode) return metadata.referralCode;
    const currentCanonicalId = getCanonicalUserId(currentUser);
    const newCode = `${currentCanonicalId || currentUser.id}`;

    // Update Clerk metadata
    await currentUser.update({
      unsafeMetadata: { ...metadata, referralCode: newCode },
    });

    // Also update Sanity with the referral code
    try {
      const { client } = await import('@/sanityClient');
      const userDoc = await client.fetch(
        `*[_type == "users" && (clerkId == $clerkId || clerkProdId == $prodId)] | order(isAdmin desc, _updatedAt desc)[0]`,
        { clerkId: currentCanonicalId, prodId: currentUser.id }
      );

      if (userDoc) {
        await client.patch(userDoc._id).set({ referralCode: newCode }).commit();
      } else {
        // Create user document if it doesn't exist
        await client.create({
          _type: 'users',
          clerkId: currentCanonicalId,
          ...(currentUser.id !== currentCanonicalId ? { clerkProdId: currentUser.id } : {}),
          email: currentUser.primaryEmailAddress?.emailAddress || '',
          referralCode: newCode,
          points: 0,
        });
      }
    } catch (error) {
      console.error('Error updating referral code in Sanity:', error);
    }

    return newCode;
  };

  const loadReferralData = useCallback(async () => {
    const currentUser = userRef.current;
    if (!currentUser) return;
    try {
      setLoading(true);
      const code = await getOrCreateReferralCode();
      setReferralCode(code);
      const metadata = currentUser.unsafeMetadata as UserMetadata;
      setUsedReferralCode(metadata?.referralBy || "");

      let totalPoints = metadata?.points ?? 0;
      let currentReferrals = Array.isArray(metadata?.referrals)
        ? metadata.referrals
        : [];
      try {
        const snapshot = await pointsApi.getWallet(() => getTokenRef.current());
        totalPoints = snapshot.points;
        if (snapshot.referralBy) setUsedReferralCode(snapshot.referralBy);
        if (Array.isArray(snapshot.referrals) && snapshot.referrals.length > 0) {
          currentReferrals = snapshot.referrals;
        }
      } catch {
        try {
          const { client } = await import('@/sanityClient');
          const userDoc = await client.fetch(
            `*[_type == "users" && (clerkId == $clerkId || clerkProdId == $prodId)] | order(isAdmin desc, _updatedAt desc)[0]`,
            { clerkId: canonicalId, prodId: currentUser.id }
          );
          if (userDoc?.points !== undefined) totalPoints = userDoc.points;
          if (userDoc?.referralBy) setUsedReferralCode(userDoc.referralBy);
          if (userDoc?.referrals && Array.isArray(userDoc.referrals)) {
            currentReferrals = userDoc.referrals;
          }
        } catch (error) {
          console.error('Error loading data from Sanity:', error);
        }
      }
      setReferrals(currentReferrals);
      setStats({
        totalPoints: totalPoints,
        referralPoints: currentReferrals.reduce(
          (sum, r) => sum + (r.pointsEarned || 0),
          0
        ),
        totalReferrals: currentReferrals.length,
        completedReferrals: currentReferrals.filter(
          (r) => r.status === "completed"
        ).length,
        pendingReferrals: currentReferrals.filter((r) => r.status === "pending")
          .length,
        activeReferrals: currentReferrals.filter((r) => r.status === "active")
          .length,
      });
    } catch (error) {
      console.error("Error loading referral data:", error);
      showAlert("Fel", "Kunde inte ladda referral-data. Försök igen.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [canonicalId]);

  useEffect(() => {
    if (isLoaded && user) loadReferralData();
  }, [isLoaded, user?.id, loadReferralData]);

  const handleShare = async () => {
    try {
      // Use the EXPO_PUBLIC_DEV_URL from environment variables
      const previewUrl = process.env.EXPO_PUBLIC_DEV_URL || `https://expo.dev/preview/update?projectId=${Constants.expoConfig?.extra?.eas?.projectId || 'c7b65ce0-2aa6-4b42-b6d7-4f04277bc839'}&group=latest`;

      const message = `Hej! Använd min referral-kod ${referralCode} och få bonuspoäng 🎁\n\nLadda ner appen här: ${previewUrl}`;
      await Share.share({
        message,
      });
    } catch (error) {
      showAlert("Fel", "Kunde inte dela koden.");
    }
  };

  const handleAddReferralCode = async () => {
    const code = inputReferralCode.trim();

    if (!code) {
      showAlert("Fel", "Vänligen ange en referral-kod");
      return;
    }

    if (code === referralCode) {
      showAlert("Fel", "Du kan inte använda din egen referral-kod");
      return;
    }

    if (usedReferralCode) {
      showAlert("Info", "Du har redan använt en referral-kod");
      return;
    }

    setIsProcessingReferral(true);

    try {
      const result = await pointsApi.applyReferralCode(getToken, code);
      const updatedReferrals = [...referrals, result.referral];
      const updatedStats = {
        ...stats,
        totalPoints: result.points,
        referralPoints: stats.referralPoints + result.referralBonus,
        totalReferrals: updatedReferrals.length,
        completedReferrals: stats.completedReferrals + 1,
      };

      await user?.reload();
      setReferrals(updatedReferrals);
      setStats(updatedStats);
      setUsedReferralCode(code);
      setInputReferralCode("");

      showAlert(
        "Referral lyckades! 🎉",
        `Du har fått ${result.referralBonus} bonuspoäng! ${result.referrerName} har också fått ${result.referralBonus} poäng.`
      );

      // Send notification to referrer
      await nativeNotifyAPI.sendNotification({
        title: "Referral bonus! 🎉",
        message: `${user?.fullName || user?.firstName || 'En användare'} använde din referral-kod och du fick ${result.referralBonus} bonuspoäng!`,
        subID: result.referrerClerkId,
        pushData: {
          type: "referral_bonus",
          amount: result.referralBonus,
          fromUser: user?.fullName || user?.firstName || 'En användare',
        },
      }).catch(() => {});
    } catch (error: any) {
      console.error("Referral error:", error);
      showAlert("Fel", error.message || "Kunde inte använda referral-koden");
    } finally {
      setIsProcessingReferral(false);
    }
  };

  if (loading) {
    return (
      <SafeAreaView
        className={`flex-1 justify-center items-center ${
          isDark ? "bg-dark" : "bg-light"
        }`}
      >
        <ActivityIndicator size="large" color={isDark ? "#fff" : "#000"} />
        <AutoText className={`mt-4 ${isDark ? "text-white" : "text-gray-900"}`}>
          Laddar referral-data...
        </AutoText>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView className={`flex-1 ${isDark ? "bg-dark" : "bg-light"}`}>
      {/* Header */}
      <Animated.View entering={FadeInDown.delay(100).springify()}>
        <ScreenHeader
          title="Referrals"
          subtitle="Earn bonus points by inviting friends"
          showBack
          rightIcon="refresh"
          onRightPress={loadReferralData}
          rightAccessibilityLabel="Refresh referrals"
        />
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 20, paddingBottom: 12 }}>
          <AppIcon name="warning-outline" size={15} color={theme.accent} />
          <AutoText className={`flex-1 text-xs ${isDark ? "text-gray-400" : "text-gray-500"}`}>
            Each user can refer up to 10 other users.
          </AutoText>
        </View>
      </Animated.View>

      {/* Content */}
      <ScrollView
        className="flex-1 px-6 mt-6"
        contentContainerStyle={{ paddingBottom: 40 }}
      >
        {/* Points Summary with gradient */}
        <Animated.View
          entering={FadeInUp.delay(200).springify()}
          className="mb-6 gap-2"
        >
          <LinearGradient
            colors={getPremiumGradient() as [string, string]}
            start={{ x: 0.5, y: 0 }}
            end={{ x: 0.5, y: 1 }}
            className="p-5 rounded-2xl shadow-lg items-center"
            style={{
              alignItems: "center",
              justifyContent: "center",
              padding: 24,
              borderRadius: 20,
              shadowColor: "#000",
              shadowOpacity: 0.1,
              shadowRadius: 6,
              shadowOffset: { width: 0, height: 3 },
              elevation: 5,
            }}
          >
            <AutoText
              className={`text-sm mb-1 ${
                isDark ? "text-white " : "text-black"
              }`}
            >
              Totala poäng
            </AutoText>
            <AutoText
              className={`text-3xl font-extrabold e ${
                isDark ? "text-white " : "text-black"
              }`}
            >
              {stats.totalPoints}
            </AutoText>
            <AutoText
              className={`text-xs mt-1 ${isDark ? "text-white" : "text-black"}`}
            >
              {stats.referralPoints > 0
                ? `+${stats.referralPoints} poäng från referrals`
                : "Inga referralpoäng ännu"}
            </AutoText>
          </LinearGradient>
        </Animated.View>
        {/* Referral Stats Cards */}
        <Animated.View
          entering={FadeInUp.delay(300).springify()}
          className="my-2 flex-row flex-wrap justify-between"
        >
          {/* Total Referrals */}
          <View
            className={`w-[48%] p-4 mb-4 rounded-2xl shadow-lg text-center items-center border  ${
              isDark
                ? "bg-dark-card border-gray-700"
                : "bg-light-card border-gray-100"
            }`}
            style={{
              shadowColor: "#000",
              shadowOpacity: 0.15,
              shadowRadius: 6,
              shadowOffset: { width: 0, height: 3 },
              elevation: 5,
            }}
          >
            <AutoText className="text-sm text-gray-400 mb-2">Totalt</AutoText>
            <AutoText
              className={`text-2xl font-bold ${
                isDark ? "text-white" : "text-black"
              }`}
            >
              {stats.totalReferrals}
            </AutoText>
          </View>

          {/* Active Referrals */}
          <View
            className={`w-[48%] p-4 mb-4 rounded-2xl shadow-lg text-center items-center border ${
              isDark
                ? "bg-dark-card border-gray-700"
                : "bg-light-card border-gray-100"
            }`}
            style={{
              shadowColor: "#000",
              shadowOpacity: 0.15,
              shadowRadius: 6,
              shadowOffset: { width: 0, height: 3 },
              elevation: 5,
            }}
          >
            <AutoText className="text-sm text-gray-400 mb-2">Aktiva</AutoText>
            <AutoText className={`text-2xl font-bold text-green-500`}>
              {stats.activeReferrals || stats.completedReferrals}
            </AutoText>
          </View>

          {/* Pending Referrals */}
          <View
            className={`w-[48%] p-4 mb-4 rounded-2xl shadow-lg text-center items-center border ${
              isDark
                ? "bg-dark-card border-gray-700"
                : "bg-light-card border-gray-100"
            }`}
            style={{
              shadowColor: "#000",
              shadowOpacity: 0.15,
              shadowRadius: 6,
              shadowOffset: { width: 0, height: 3 },
              elevation: 5,
            }}
          >
            <AutoText className="text-sm text-gray-400 mb-2">Väntar</AutoText>
            <AutoText className={`text-2xl font-bold text-yellow-500`}>
              {stats.pendingReferrals}
            </AutoText>
          </View>

          {/* Completed Referrals */}
          <View
            className={`w-[48%] p-4 mb-4 rounded-2xl shadow-lg text-center items-center border ${
              isDark
                ? "bg-dark-card border-gray-700"
                : "bg-light-card border-gray-100"
            }`}
            style={{
              shadowColor: "#000",
              shadowOpacity: 0.15,
              shadowRadius: 6,
              shadowOffset: { width: 0, height: 3 },
              elevation: 5,
            }}
          >
            <AutoText className="text-sm text-gray-400 mb-2">Genomförda</AutoText>
            <AutoText className={`text-2xl font-bold text-blue-500`}>
              {stats.completedReferrals}
            </AutoText>
          </View>
        </Animated.View>
        {/* Tabs */}

        <View className="flex-row justify-center my-6">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.key;
            return (
              <TouchableOpacity
                key={tab.key}
                onPress={() => setActiveTab(tab.key as any)}
                onPressIn={() => setActiveTab(tab.key as any)}
                className="relative mx-2 rounded-t-lg px-4 py-2"
              >
                <View className="flex-row items-center gap-1">
                  <AppIcon
                    name={tab.icon as any}
                    size={12}
                    color={
                      isActive ? "#132B55" : isDark ? "#9ca3af" : "#6b7280"
                    }
                  />
                  <AutoText
                    className={`text-base font-medium ${
                      isActive
                        ? "text-blue-500"
                        : isDark
                        ? "text-gray-400/50"
                        : "text-gray-500/50"
                    }`}
                  >
                    {tab.label}
                  </AutoText>
                </View>
                {isActive ? (
                  <View className="absolute bottom-0 left-0 right-0 h-0.5 rounded-full bg-primary" />
                ) : null}
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Code Tab */}
        {activeTab === "code" && (
          <Animated.View
            entering={FadeInUp.delay(100).springify()}
            className="mt-2"
            style={{
              shadowColor: "#000",
              shadowOpacity: 0.15,
              shadowRadius: 6,
              shadowOffset: { width: 0, height: 3 },
              elevation: 5,
            }}
          >
            <View
              className={`p-5 rounded-2xl shadow-md mb-6 border ${
                isDark
                  ? "bg-dark-card border-gray-700"
                  : "bg-light-card border-gray-100"
              }`}
            >
              <View className="flex flex-row gap-3 items-center my-3  ">
                <AutoText
                  className={`text-base font-bold mb-4 ${
                    isDark ? "text-white" : "text-gray-900"
                  }`}
                >
                  Din kod :
                </AutoText>
                <AutoText
                  className={`text-sm font-medium mb-4 ${
                    isDark ? "text-white" : "text-black"
                  }`}
                >
                  {referralCode}
                </AutoText>
              </View>

              <View className="flex-row gap-3">
                <PrimaryButton label="Kopiera kod" variant="secondary" onPress={() => {
                  Share.share({ message: referralCode });
                  showAlert("Kopierad", "Koden kopierad!");
                }} style={{ flex: 1 }} />
                <TouchableOpacity
                  onPress={handleShare}
                  className="flex-1 bg-green-500 p-3 rounded-xl items-center"
                >
                  <AutoText className="text-white font-semibold text-base">
                    Dela
                  </AutoText>
                </TouchableOpacity>
              </View>
            </View>
          </Animated.View>
        )}
        {activeTab === "users" && (
          <Animated.View
            entering={FadeInUp.delay(150).springify()}
            className="mt-2"
            style={{
              shadowColor: "#000",
              shadowOpacity: 0.15,
              shadowRadius: 6,
              shadowOffset: { width: 0, height: 3 },
              elevation: 5,
            }}
          >
            {referrals.length === 0 ? (
              <View
                className={`p-5 rounded-2xl shadow-md mb-6 border items-center justify-center  ${
                  isDark
                    ? "bg-dark-card border-gray-700"
                    : "bg-light-card border-gray-100"
                }`}
              >
                <AppIcon
                  name="people-outline"
                  size={40}
                  color={isDark ? "#9ca3af" : "#6b7280"}
                />
                <AutoText
                  className={`mt-2 ${
                    isDark ? "text-gray-400" : "text-gray-500"
                  }`}
                >
                  Inga referral-användare ännu.
                </AutoText>
              </View>
            ) : (
              referrals.map((ref, index) => (
                <Animated.View
                  key={ref.id}
                  entering={FadeInUp.delay(200 + index * 100).springify()}
                  className="mb-4"
                >
                  <View
                    className={`p-4 rounded-xl mb-3 ${
                      isDark ? "bg-dark-card" : "bg-light-card"
                    }`}
                  >
                    <View className="flex-row items-center justify-between">
                      <View className="flex-row items-center flex-1">
                        <View className="w-12 h-12 rounded-full bg-gray-300 mr-3 overflow-hidden">
                          <View className="w-full h-full bg-gray-400 items-center justify-center">
                            <AutoText className="text-white font-bold text-lg">
                              {ref.name.charAt(0).toUpperCase()}
                            </AutoText>
                          </View>
                        </View>
                        <View className="flex-1">
                          <View className="flex flex-row justify-between items-center my-1">
                            <AutoText
                              className={`font-semibold ${
                                isDark ? "text-white" : "text-gray-900"
                              }`}
                            >
                              {ref.name}
                            </AutoText>
                            <View className="flex-row items-center gap-2">
                              <View
                                className={`px-2 py-1 rounded-full ${
                                  ref.status === "active" || ref.status === "completed"
                                    ? "bg-green-100"
                                    : ref.status === "pending"
                                    ? "bg-yellow-100"
                                    : "bg-blue-100"
                                }`}
                              >
                                <AutoText
                                  className={`text-xs font-medium ${
                                    ref.status === "active" || ref.status === "completed"
                                      ? "text-green-700"
                                      : ref.status === "pending"
                                      ? "text-yellow-700"
                                      : "text-blue-700"
                                  }`}
                                >
                                  {ref.status === "active"
                                    ? "Genomförd & Aktiv"
                                    : ref.status === "pending"
                                    ? "Väntar"
                                    : "Genomförd & Aktiv"}
                                </AutoText>
                              </View>
                              {ref.status === "active" && (
                                <View className="flex-row items-center gap-1">
                                  <AppIcon name="checkmark-circle" size={14} color="#22c55e" />
                                  <AutoText className="text-xs text-green-600 font-medium">
                                    Bonus mottagen
                                  </AutoText>
                                </View>
                              )}
                            </View>
                          </View>

                          <AutoText
                            className={`text-sm mt-2 ${
                              isDark ? "text-gray-400" : "text-gray-600"
                            }`}
                          >
                            {ref.clerkId}
                          </AutoText>

                          <View className="flex-row items-center justify-between mt-2">
                            <AutoText
                              className={`text-xs ${
                                isDark ? "text-gray-500" : "text-gray-500"
                              }`}
                            >
                              Anslöt: {new Date(ref.joinedAt).toLocaleDateString(currentDateLocale())}
                            </AutoText>

                            <View className="flex-row items-center gap-1 mt-2">
                              <AppIcon
                                name="trophy-outline"
                                size={12}
                                color={ref.pointsEarned > 0 ? "#22c55e" : "#9ca3af"}
                              />
                              <AutoText
                                className={`text-xs font-semibold ${
                                  ref.pointsEarned > 0
                                    ? "text-green-500"
                                    : "text-gray-400"
                                }`}
                              >
                                +{ref.pointsEarned} poäng
                              </AutoText>
                            </View>
                          </View>
                        </View>
                      </View>
                    </View>
                  </View>
                </Animated.View>
              ))
            )}
          </Animated.View>
        )}

        {activeTab === "add-referral" && (
          <Animated.View
            entering={FadeInUp.delay(200).springify()}
            className="mt-2"
            style={{
              shadowColor: "#000",
              shadowOpacity: 0.15,
              shadowRadius: 6,
              shadowOffset: { width: 0, height: 3 },
              elevation: 5,
            }}
          >
            <View
              className={`p-5 rounded-2xl shadow-md mb-6 border  ${
                isDark
                  ? "bg-dark-card border-gray-700"
                  : "bg-light-card border-gray-100"
              }`}
            >
              <Input
                placeholder={referralCodeHint}
                value={inputReferralCode}
                onChangeText={setInputReferralCode}
                placeholderTextColor={isDark ? "#9ca3af" : "#6b7280"}
                className={`p-4 rounded-xl mb-5 border ${
                  isDark
                    ? "bg-dark/50 text-white border-gray-700"
                    : "bg-light/50 text-black border-gray-100"
                }`}
              />
              <PrimaryButton
                label={isProcessingReferral ? "Bearbetar..." : "Använd referral-kod"}
                onPress={handleAddReferralCode}
                loading={isProcessingReferral}
                disabled={!inputReferralCode.trim()}
              />
            </View>
          </Animated.View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

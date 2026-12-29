import { currentDateLocale } from "@/app/lib/time";
import { Platform } from 'react-native';
import { AutoText } from "@/app/components/ui/AutoText";
import icons from "@/app/constants/icons";
import { useTheme } from "@/app/context/ThemeContext";
import { getPremiumGradient } from "@/app/utils/getPremiumGradient";
import { showAlert } from "@/app/utils/showAlert";

// No Stripe imports needed - using universal implementation

import { useAuth, useUser } from "@clerk/clerk-expo";
import { getCanonicalUserId } from "@/app/utils/clerkUser";
import { pointsApi } from "@/app/services/pointsApi";
import { Ionicons } from "@expo/vector-icons";
import AppIcon from "@/app/components/ui/AppIcon";
import PrimaryButton from "@/app/components/ui/PrimaryButton";
import ScreenHeader from "@/app/components/ui/ScreenHeader";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Linking,
  ScrollView,
  TouchableOpacity,
  View,
} from "react-native";
import Animated, {
  FadeIn,
  FadeInDown,
  FadeInUp,
  FadeOut,
  ZoomIn,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
} from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import PaymentStripeJS from "@/app/components/PaymentStripeJS";
import RedirectIfSignedOut from "@/app/components/RedirectIfSignedOut";
import { ONLINE_PAYMENTS_ENABLED, WALLET_TOPUP_UNAVAILABLE_MESSAGE } from "@/app/config/onlinePayments";

interface Referral {
  id: string;
  clerkId: string;
  name: string;
  joinedAt: string;
  status: "pending" | "completed" | "active";
  pointsEarned: number;
}

interface Transaction {
  id: string;
  type: "earned" | "spent" | "withdrawn";
  points: number;
  description: string;
  date: string;
}

interface UserMetadata {
  points?: number;
  referrals?: Referral[];
  transactions?: Transaction[];
  lastRewardDate?: string;
  streak?: number;
}

export default function Wallet() {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const { user, isLoaded } = useUser();
  const { getToken } = useAuth();
  const router = useRouter();

  const stripeAvailable = ONLINE_PAYMENTS_ENABLED;

  const [points, setPoints] = useState(0);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [lastRewardDate, setLastRewardDate] = useState<string | null>(null);
  const [streak, setStreak] = useState(0);
  const [globalDisable, setGlobalDisable] = useState(false);
  const pulse = useSharedValue(1);

  const loadWalletData = useCallback(async () => {
    if (!user) return;
    try {
      const snapshot = await pointsApi.getWallet(getToken);
      setPoints(snapshot.points);
      setTransactions(snapshot.transactions ?? []);
      setLastRewardDate(snapshot.lastRewardDate ?? null);
      setStreak(snapshot.streak ?? 0);
    } catch (error) {
      console.warn('Could not load authoritative wallet:', error);
    }
  }, [user, getToken]);

  useEffect(() => {
    if (isLoaded && user) {
      loadWalletData();
    }
  }, [isLoaded, user, loadWalletData]);

  useEffect(() => {
    pulse.value = withRepeat(
      withSequence(withSpring(1.1), withSpring(0.9)),
      -1,
      true
    );
  }, []);

  const walletValue = (points / 100) * 10;

  const handleDailyReward = async () => {
    const today = new Date().toISOString().split("T")[0];
    if (lastRewardDate === today) {
      return showAlert("Redan hämtad", "Du har redan hämtat dagens belöning!");
    }

    try {
      const result = await pointsApi.claimDailyReward(getToken);
      setPoints(result.points);
      setTransactions(result.transactions);
      setLastRewardDate(result.lastRewardDate);
      setStreak(result.streak);
      await user?.reload();
    } catch (error: any) {
      const msg = error?.message || "Kunde inte hämta dagens belöning.";
      if (msg.toLowerCase().includes("already claimed")) {
        setLastRewardDate(today);
        showAlert("Redan hämtad", "Du har redan hämtat dagens belöning!");
      } else {
        showAlert("Fel", msg);
      }
    }
  };

  const handlePaymentSuccess = async (purchasedPoints: number, amountPaid: number, sessionId?: string) => {
    console.log("💎 [PAYMENT SUCCESS] Confirming Stripe purchase", { purchasedPoints, amountPaid, hasSessionId: Boolean(sessionId) });

    if (!user) return;

    try {
      if (sessionId) {
        const result = await pointsApi.confirmStripePurchase(getToken, { sessionId });
        setPoints(result.points);
        setTransactions(result.transactions);
        await user.reload();

        setTimeout(() => {
          showAlert(
            "🎉 Poäng tillagda!",
            `Grattis! Du har nu ${result.points} poäng i din wallet.\n\nDin senaste transaktion:\n+${result.creditedPoints || purchasedPoints} poäng för ${amountPaid} SEK`
          );
        }, 500);
        return;
      }

      await loadWalletData();
      setTimeout(() => {
        showAlert("Betalning mottagen", "Ditt saldo uppdateras så snart betalningen har bekräftats.");
      }, 500);
    } catch (error) {
      console.error('❌ Error updating points after payment:', error);
      showAlert("Fel", "Poängen kunde inte uppdateras. Kontakta support.");
    }
  };
  const topUps = [
    { amount: 49, points: 500 },
    { amount: 99, points: 1100 },
    { amount: 149, points: 1700 },
    { amount: 199, points: 2300 },
    { amount: 249, points: 2900 },
    { amount: 299, points: 3500 },
    { amount: 399, points: 4800 },
    { amount: 499, points: 6000 },
  ];
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: pulse.value }],
  }));

  // Payment processing is now handled by Stripe
  if (!isLoaded || !user) {
    return (
      <SafeAreaView
        className={`flex-1 ${isDark ? "bg-dark" : "bg-light"
          } justify-center items-center`}
      >
        <RedirectIfSignedOut />
        <ActivityIndicator size="large" color={isDark ? "#fff" : "#000"} />
        <AutoText className={`mt-4 ${isDark ? "text-white" : "text-gray-900"}`}>
          Laddar wallet...
        </AutoText>
      </SafeAreaView>
    );
  }
  // No Stripe URL callback handling needed for universal implementation

  // No deep link handling needed for universal Stripe implementation

  return (
    <SafeAreaView 
      edges={["top", "left", "right"]} 
      className={`flex-1 ${isDark ? "bg-dark" : "bg-light"}`}
    >
      <ScreenHeader title="Your wallet" subtitle="Recent activity and transactions" showBack />

      <ScrollView
        className=" mt-4 px-6 "
        contentContainerStyle={{ paddingBottom: 100 }}
      >
        {/* Modern Wallet Card */}
        <Animated.View entering={FadeInUp.duration(600)}>
          <LinearGradient
            colors={getPremiumGradient() as [string, string, ...string[]]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            locations={[0, 0.5, 1]}
            className="p-6 rounded-3xl shadow-lg"
            style={{
              borderRadius: 20,
              shadowColor: "#000",
              shadowOpacity: 0.1,
              shadowRadius: 6,
              shadowOffset: { width: 0, height: 3 },
              elevation: 5,
            }}
          >
            <View className="flex-row justify-between items-center rounded-3xl p-5">
              <View>
                <AutoText
                  className={` text-sm mb-2 ${isDark ? "text-white" : "text-dark"
                    }`}
                >
                  Totala poäng
                </AutoText>
                <AutoText
                  className={`text-4xl font-extrabold mb-2 ${isDark ? "text-white" : "text-dark"
                    }`}
                >
                  {points} poäng
                </AutoText>
                <AutoText
                  className={` mt-1 ${isDark ? "text-white" : "text-dark"}`}
                >
                  {walletValue > 0
                    ? `≈ ${walletValue.toFixed(2)} kr`
                    : "Inget värde ännu"}
                </AutoText>
              </View>
              <Image
                source={icons.wallet}
                className={` w-14 h-14 ${isDark ? "text-white" : "text-dark"}`}
              />
            </View>
          </LinearGradient>
        </Animated.View>

        {/* Daily Reward Week Map */}
        <Animated.View entering={FadeInDown.delay(300)} className="mt-6">
          <AutoText
            className={`text-lg font-bold mb-5 ${isDark ? "text-white" : "text-gray-900"
              }`}
          >
            Dagliga Belöningar
          </AutoText>
          <View className="flex-row justify-between">
            {Array.from({ length: 7 }).map((_, i) => {
              const day = i + 1;
              const isClaimed = day <= streak;
              const isToday = day === streak + 1;
              return (
                <TouchableOpacity
                  key={day}
                  onPress={isToday ? handleDailyReward : undefined}
                  disabled={!isToday}
                  className={`flex-1 mx-1 p-1.5 rounded-xl items-center shadow-md ${isDark ? "bg-dark-card" : "bg-light-card"
                    }`}
                  style={{
                    shadowColor: "#000",
                    shadowOpacity: 0.1,
                    shadowRadius: 6,
                    shadowOffset: { width: 0, height: 3 },
                    elevation: 5,
                  }}
                >
                  {isClaimed ? (
                    <AppIcon
                      name="checkmark-circle"
                      size={20}
                      color="#22c55e"
                    />
                  ) : isToday ? (
                    <Animated.View style={animatedStyle}>
                      <AppIcon name="gift" size={20} color="#facc15" />
                    </Animated.View>
                  ) : (
                    <AppIcon
                      name="lock-closed"
                      size={20}
                      color={isDark ? "#6b7280" : "#9ca3af"}
                    />
                  )}
                  <AutoText
                    className={`mt-2 text-[9px]  flex-1 flex-row ${isDark ? "text-white" : "text-gray-900"
                      }`}
                  >
                    Dag{day}
                  </AutoText>
                </TouchableOpacity>
              );
            })}
          </View>
        </Animated.View>

        {/* Action Buttons */}
        <View style={{ flexDirection: "row", marginTop: 24, gap: 12 }}>
          <PrimaryButton label="Tjäna poäng" variant="secondary" onPress={() => router.push("/profile/referral-users")} style={{ flex: 1 }} />
          <PrimaryButton label="Överför poäng" onPress={() => router.push("/(home)/profile/transfer-points")} style={{ flex: 1 }} />
        </View>
        {/* Online top-up is paused until the client's Stripe account is ready. */}
        {stripeAvailable ? (
          <>
            <View className="flex-row items-center justify-between mb-2 mt-2">
              <AutoText
                className={`text-lg font-bold mt-4 ${isDark ? "text-white" : "text-gray-900"
                  }`}
              >
                Köp poäng
              </AutoText>
              <AutoText
                className={`text-xs  mt-4 bg-green-500 bg-opacity-10 px-3 py-1 rounded-full `}
              >
                Premium medlemskap
              </AutoText>
            </View>

            <AutoText
              className={`text-xs mb-4 ${isDark ? "text-gray-400" : "text-gray-600"
                }`}
            >
              Välj mellan Bankkort, Klarna, Apple Pay, Google Pay ... och fler !
            </AutoText>

            <View className="mt-4 flex-row flex-wrap justify-between gap-2">
              {topUps.map((topUp, index) => {
                const isLastTwo = index >= topUps.length - 2; // last two items
                const isPopular = index === 1; // Make the second option "popular"
                return (
                  <Animated.View
                    key={topUp.amount}
                    entering={FadeIn.duration(500).delay(index * 100)}
                    exiting={FadeOut.duration(500)}
                    className={`relative rounded-xl overflow-hidden ${isLastTwo ? "w-[48%]" : "w-[30%]"
                      }`}
                  >
                    {isPopular && (
                      <View className="absolute top-4 right-0 z-10">
                        <View className="bg-orange-500 px-2 py-1 rounded-bl-lg rounded-tr-lg shadow-lg">
                          <AutoText className="text-white text-[8px] font-bold">
                            POPULÄR
                          </AutoText>
                        </View>
                      </View>
                    )}

                    <PaymentStripeJS
                      amount={topUp.amount}
                      points={topUp.points}
                      isDark={isDark}
                      onPaymentSuccess={handlePaymentSuccess}
                      disableAll={globalDisable}
                      setDisableAll={setGlobalDisable}
                      isWallet={true}
                    />
                  </Animated.View>
                );
              })}
            </View>
          </>
        ) : (
          <View
            className={`mt-6 rounded-2xl p-4 ${isDark ? "bg-dark-card" : "bg-light-card"}`}
          >
            <AutoText className={`text-base font-bold ${isDark ? "text-white" : "text-gray-900"}`}>
              Köp poäng
            </AutoText>
            <AutoText className={`mt-2 text-xs ${isDark ? "text-gray-300" : "text-gray-600"}`}>
              {WALLET_TOPUP_UNAVAILABLE_MESSAGE}
            </AutoText>
          </View>
        )}

        {/* Transaction History */}
        <AutoText
          className={`text-lg font-semibold mt-8 mb-4 ${isDark ? "text-white" : "text-gray-900"
            }`}
        >
          Senaste aktivitet
        </AutoText>
        {transactions.length === 0 ? (
          <AutoText className={`${isDark ? "text-gray-400" : "text-gray-600"}`}>
            Inga transaktioner ännu
          </AutoText>
        ) : (
          transactions.map((tx) => (
            <Animated.View
              key={tx.id}
              entering={ZoomIn.duration(300)}
              className="flex-row justify-between items-center mb-3 "
            >
              <View
                className={`flex-1 flex-row items-center p-4 rounded-xl  ${isDark ? "bg-dark-card" : "bg-light-card"
                  }`}
                style={{
                  shadowColor: "#000",
                  shadowOpacity: 0.12,
                  shadowRadius: 6,
                  shadowOffset: { width: 0, height: 3 },
                  elevation: 5, // only works on Android
                }}
              >
                <AppIcon
                  name={
                    tx.description.includes("Dag") || tx.description.includes("belöning")
                      ? "gift"
                      : tx.description.includes("Köp") || tx.description.includes("poäng för")
                        ? "card"
                        : tx.description.includes("Överfört") || tx.description.includes("till mottagare")
                          ? "swap-horizontal"
                          : tx.description.includes("Mottagit") || tx.description.includes("från")
                            ? "arrow-down-circle"
                            : tx.type === "earned"
                              ? "trending-up"
                              : tx.type === "spent"
                                ? "cart"
                                : "wallet"
                  }
                  size={18}
                  color={
                    tx.description.includes("Dag") || tx.description.includes("belöning")
                      ? "#f59e0b" // Yellow for daily rewards
                      : tx.description.includes("Köp") || tx.description.includes("poäng för")
                        ? "#132B55" // Blue for purchases
                        : tx.description.includes("Överfört") || tx.description.includes("till mottagare")
                          ? "#ef4444" // Red for sent transfers
                          : tx.description.includes("Mottagit") || tx.description.includes("från")
                            ? "#22c55e" // Green for received transfers
                            : tx.type === "earned"
                              ? "#22c55e"
                              : tx.type === "spent"
                                ? "#ef4444"
                                : "#f59e0b"
                  }
                  style={{ marginRight: 8 }}
                />
                <View className="flex-1 justify-between gap-2">
                  <AutoText
                    className={`font-semibold text-xs ${isDark ? "text-white" : "text-gray-900"
                      }`}
                  >
                    {tx.description}
                  </AutoText>
                  <AutoText
                    className={`${isDark ? "text-gray-400" : "text-gray-500"
                      } text-[9px]`}
                  >
                    {new Date(tx.date).toLocaleDateString(currentDateLocale())}
                  </AutoText>
                </View>
                <AutoText
                  className={`ml-2 font-bold text-xs ${tx.type === "earned"
                    ? "text-green-500"
                    : tx.type === "spent"
                      ? "text-red-500"
                      : "text-yellow-400"
                    }`}
                >
                  {tx.type === "earned"
                    ? `+${tx.points} poäng`
                    : `-${tx.points} poäng`}
                </AutoText>
              </View>
            </Animated.View>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

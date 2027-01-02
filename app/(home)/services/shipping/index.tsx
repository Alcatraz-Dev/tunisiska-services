import { currentDateLocale } from "@/app/lib/time";
import { getClerkProfileFields, getCanonicalUserId } from "@/app/utils/clerkUser";
import { pointsApi } from "@/app/services/pointsApi";
import { useWalletBalance } from "@/app/hooks/useWalletBalance";
import {
  clampCombinedPoints,
  createBookingIdempotencyKey,
  getBookingDisplayTotal,
  getPointsUsedForPayment,
  pointsForSek,
  sekForPoints,
} from "@/app/utils/bookingPoints";
import { showPointsPaymentError } from "@/app/utils/pointsAlerts";
import {
  BookingScreen,
  BookingScroll,
  BookingSection,
  BookingChoice,
  BookingInput,
  BookingPickerField,
  BookingToggle,
  PaymentMethodPicker,
  BookingSummary,
  BookingFooter,
  BookingFooterNote,
} from "@/app/components/booking/BookingKit";
import React, { useState, useEffect } from "react";
import {
  View,
  TouchableOpacity,
  ScrollView,
  Alert,
  Platform,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import AppIcon from "@/app/components/ui/AppIcon";
import PrimaryButton from "@/app/components/ui/PrimaryButton";
import { Calendar } from "react-native-calendars";
import { useTheme } from "../../../context/ThemeContext";
import { useRouter } from "expo-router";
import ShippingCategoryCheckbox from "@/app/components/ShippingCategoryDropdown";
import { useAuth, useUser } from "@clerk/clerk-expo";
import { AutoText } from "@/app/components/ui/AutoText";
import Input from "@/app/components/ui/Input";
import { showAlert } from "@/app/utils/showAlert";
import { ShippingOrderService } from "@/app/services/shippingOrderService";
import PaymentStripeJS from "@/app/components/PaymentStripeJS";
import { ONLINE_PAYMENTS_ENABLED, ONLINE_PAYMENTS_UNAVAILABLE_MESSAGE } from "@/app/config/onlinePayments";
import CapacityCard from "@/app/components/trips/CapacityCard";
import { useThemeColors } from "@/app/theme";
import { shadows, spacing } from "@/app/theme/spacing";
import { useLanguage } from "@/app/hooks/useLanguage";
import { translateNow } from "@/app/hooks/useTranslation";

// 🔹 Fetch shipping schedules from Sanity
const fetchShippingSchedules = async () => {
  try {
    const { client } = await import("@/sanityClient");
    const schedules = await client.fetch(`
      *[_type == "shippingSchedule" && status == "available"] {
        ...,
        _id,
        route,
        departureTime,
        capacity,
        availableCapacity,
        vehicle,
      }
    `);
    return schedules;
  } catch (error) {
    console.error("Error fetching shipping schedules:", error);
    return [];
  }
};

export default function ShippingPage() {
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const theme = useThemeColors();
  const router = useRouter();
  const { user } = useUser();
  const { getToken } = useAuth();
  const canonicalId = getCanonicalUserId(user);
  const { language } = useLanguage();
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [availableTrips, setAvailableTrips] = useState<any[]>([]);
  const [selectedTrip, setSelectedTrip] = useState<any>(null);
  const [shippingSchedules, setShippingSchedules] = useState<any[]>([]);

  const [kg, setKg] = useState("");
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [usePoints, setUsePoints] = useState(false);

  // Customer info
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");

  // Recipient info
  const [recipientName, setRecipientName] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");

  // Payment
  const [paymentMethod, setPaymentMethod] = useState<
    "stripe" | "points" | "combined" | "cash"
  >("cash");
  const [pointsToUse, setPointsToUse] = useState(0);

  const {
    points: walletPoints,
    setPoints: setWalletPoints,
    refresh: refreshWallet,
  } = useWalletBalance();

  // Pre-fill user information from Clerk; the wallet hook loads the
  // authoritative server balance.
  useEffect(() => {
    if (user) {
      const { fullName, phoneNumber } = getClerkProfileFields(user);
      const emailAddress = user.primaryEmailAddress?.emailAddress || "";

      if (fullName && !customerName) setCustomerName(fullName);
      if (phoneNumber && !customerPhone) setCustomerPhone(phoneNumber);
      if (emailAddress && !customerEmail) setCustomerEmail(emailAddress);
    }
  }, [user]);

  // Load shipping schedules on component mount
  useEffect(() => {
    const loadSchedules = async () => {
      const schedules = await fetchShippingSchedules();
      setShippingSchedules(schedules);
    };
    loadSchedules();
  }, []);

  // Refresh schedules when order is created
  const refreshSchedules = async () => {
    const schedules = await fetchShippingSchedules();
    setShippingSchedules(schedules);
    // Also refresh available trips if a date is selected
    if (selectedDate) {
      const trips = schedules.filter((s: any) => {
        const scheduleDate = new Date(s.departureTime)
          .toISOString()
          .split("T")[0];
        return scheduleDate === selectedDate;
      });
      setAvailableTrips(trips);
    }
  };

  // 🔹 When a date is selected → filter trips for that date
  const handleDateSelect = (day: any) => {
    // Prevent selection of past dates
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const selectedDate = new Date(day.dateString);

    if (selectedDate < today) {
      showAlert(
        "Invalid date",
        "You cannot select a date in the past."
      );
      return;
    }

    setSelectedDate(day.dateString);
    const trips = shippingSchedules.filter((s) => {
      const scheduleDate = new Date(s.departureTime)
        .toISOString()
        .split("T")[0];
      return scheduleDate === day.dateString;
    });
    setAvailableTrips(trips);
    setSelectedTrip(null);
  };

  // 🔹 Markera datumen som finns i schemat
  const markedDates = shippingSchedules.reduce((acc: any, s) => {
    const scheduleDate = new Date(s.departureTime).toISOString().split("T")[0];
    acc[scheduleDate] = {
      marked: true,
      dotColor: "#F2761B",
      selected: selectedDate === scheduleDate,
      selectedColor: "#F2761B",
    };
    return acc;
  }, {});

  // 🔹 Calculate price
  const getBasePrice = () => {
    const weight = parseFloat(kg) || 0;
    return Math.round(
      ShippingOrderService.calculateShippingPrice(weight, "standard", false, undefined, undefined),
    );
  };

  const calculateTotal = () =>
    getBookingDisplayTotal(paymentMethod, kg ? getBasePrice() : 0, pointsToUse);

  type PaymentResult = {
    success: boolean;
    pointsSpent?: number;
    spendTransactionId?: string;
    errorShown?: boolean;
  };

  const handleBooking = async () => {
    if (
      !selectedTrip ||
      selectedCategories.length === 0 ||
      !kg ||
      !customerName ||
      !customerPhone ||
      !recipientName ||
      !recipientPhone
    ) {
      return showAlert("Error", "Please fill in all required fields");
    }

    const baseAmount = getBasePrice();
    const totalCost = calculateTotal();
    let paymentResult: PaymentResult = { success: true };

    const rollbackPoints = async () => {
      if (!paymentResult.spendTransactionId || !paymentResult.pointsSpent) return true;
      try {
        const refundRes = await pointsApi.refundPoints(
          getToken,
          paymentResult.pointsSpent,
          "Återbetalning efter misslyckad bokning",
          {
            idempotencyKey: createBookingIdempotencyKey("shipping_refund"),
            originalTransactionId: paymentResult.spendTransactionId,
          },
        );
        setWalletPoints(refundRes.points);
        await refreshWallet();
        return true;
      } catch (refundError) {
        console.error("Points rollback failed:", refundError);
        await refreshWallet();
        return false;
      }
    };

    try {
      // Process payment first
      paymentResult = await processPayment(paymentMethod, baseAmount);
      if (!paymentResult.success) {
        return;
      }

      const pointsUsedForOrder =
        paymentResult.pointsSpent ??
        getPointsUsedForPayment(paymentMethod, baseAmount, pointsToUse);

      // Create shipping order
      const orderData = {
        userId: canonicalId,
        customerInfo: {
          name: customerName,
          phone: customerPhone,
          email: customerEmail,
        },
        route: selectedTrip.route,
        pickupAddress:
          selectedTrip.route
            ?.split("_")[0]
            ?.replace("stockholm", "Stockholm")
            .replace("goteborg", "Göteborg")
            .replace("malmo", "Malmö") ||
          "Stockholm",
        deliveryAddress:
          selectedTrip.route?.split("_")[1]?.replace("tunis", "Tunis") || "Tunis",
        scheduledDateTime: selectedTrip.departureTime,
        packageDetails: {
          weight: parseFloat(kg),
          dimensions: {
            length: 30,
            width: 20,
            height: 15,
          },
          description: selectedCategories.join(", "),
          value: 1000,
          isFragile: selectedCategories.includes("fragile"),
        },
        shippingSpeed: "standard" as const,
        requiresSignature: true,
        totalPrice: totalCost,
        pointsUsed: pointsUsedForOrder,
        paymentMethod,
        notes: `Recipient: ${recipientName} (${recipientPhone})`,
      };

      const result = await ShippingOrderService.createShippingOrder(orderData);

      if (result.success) {
        showAlert(
          "Booking confirmed",
          `Your shipping order has been created! Order ID: ${result.order?._id?.substring(0, 8)}`
        );
        // Refresh schedules to update available capacity
        await refreshSchedules();
        router.back();
      } else {
        const refunded = await rollbackPoints();
        showAlert(
          "Error",
          `Could not create booking: ${result.error || "Please try again."}${refunded ? "" : " Points refund is pending. Please contact support."}`
        );
      }
    } catch (error: any) {
      console.error("Booking error:", error);
      const refunded = await rollbackPoints();
      showAlert(
        "Error",
        `${error?.message || "Could not create booking"}${refunded ? "" : " Points refund is pending. Please contact support."}`
      );
    }
  };

  // Payment processing function
  const processPayment = async (
    method: string,
    amount: number
  ): Promise<PaymentResult> => {
    console.log(`Processing ${method} payment for ${amount} SEK`);

    if (!ONLINE_PAYMENTS_ENABLED && (method === "stripe" || method === "combined")) {
      showAlert("Online payments unavailable", ONLINE_PAYMENTS_UNAVAILABLE_MESSAGE);
      return { success: false, errorShown: true };
    }

    if (method === "cash") {
      return { success: true };
    }

    if (method === "points") {
      if (!user) {
        showAlert("Error", "You must be signed in");
        return { success: false, errorShown: true };
      }

      const pointsNeeded = pointsForSek(amount);
      const idempotencyKey = createBookingIdempotencyKey("shipping_spend");
      try {
        const spendRes = await pointsApi.spendPoints(
          getToken,
          pointsNeeded,
          "Fraktbokning med poäng",
          { idempotencyKey, amountSek: amount, mode: "full" },
        );
        setWalletPoints(spendRes.points);
        await user.reload().catch(() => {});
        return {
          success: true,
          pointsSpent: pointsNeeded,
          spendTransactionId: spendRes.transaction.id,
        };
      } catch (error) {
        console.error("Points payment failed:", error);
        const shown = showPointsPaymentError(error, language, pointsNeeded);
        await refreshWallet();
        if (!shown) {
          showAlert("Payment failed", "Payment could not be completed. Please try again.");
        }
        return { success: false, errorShown: true };
      }
    }

    if (method === "combined") {
      if (!user) {
        showAlert("Error", "You must be signed in");
        return { success: false, errorShown: true };
      }

      const combinedPoints = clampCombinedPoints(pointsToUse, amount, walletPoints);
      if (combinedPoints <= 0) {
        showAlert("Error", "Enter the points you want to use for this payment.");
        return { success: false, errorShown: true };
      }
      const pointsValue = sekForPoints(combinedPoints);
      const remainingAmount = Math.max(0, amount - pointsValue);
      const idempotencyKey = createBookingIdempotencyKey("shipping_combined_spend");

      try {
        const spendRes = await pointsApi.spendPoints(
          getToken,
          combinedPoints,
          "Fraktbokning (delbetalning med poäng)",
          { idempotencyKey, amountSek: amount, mode: "partial" },
        );
        setWalletPoints(spendRes.points);

        if (remainingAmount > 0) {
          const stripeResult = await processPayment("stripe", remainingAmount);
          if (!stripeResult.success) {
            const refundRes = await pointsApi
              .refundPoints(
                getToken,
                combinedPoints,
                "Återbetalning efter avbruten Stripe-betalning",
                {
                  idempotencyKey: createBookingIdempotencyKey("shipping_combined_refund"),
                  originalTransactionId: spendRes.transaction.id,
                },
              )
              .catch(() => null);
            if (refundRes) setWalletPoints(refundRes.points);
            await refreshWallet();
            return { success: false, errorShown: true };
          }
        }

        await user.reload().catch(() => {});
        return {
          success: true,
          pointsSpent: combinedPoints,
          spendTransactionId: spendRes.transaction.id,
        };
      } catch (error) {
        console.error("Combined payment failed:", error);
        const shown = showPointsPaymentError(error, language, combinedPoints);
        await refreshWallet();
        if (!shown) {
          showAlert("Payment failed", "Payment could not be completed. Please try again.");
        }
        return { success: false, errorShown: true };
      }
    }

    if (method === "stripe") {
      if (Platform.OS === "web") {
        console.log("Stripe payment not available on web");
        return { success: false, errorShown: true };
      }
      // Stripe removed - simulate payment success for native
      console.log("Stripe payment simulated for amount:", amount);
      return { success: true };
    }

    return { success: false, errorShown: true };
  };

  return (
    <BookingScreen title="Shipping" subtitle="Book between Sweden and Tunisia">

      <BookingScroll>
        {/* Kalender */}
        <BookingSection title="Select a departure date" subtitle="Dates with a scheduled departure are marked" icon="calendar-outline" />
        <View
          style={{
            borderRadius: 20,
            borderWidth: 1,
            borderColor: theme.borderSubtle,
            backgroundColor: theme.surface,
            padding: 16,
            overflow: "hidden",
            ...shadows.md,
          }}
        >
          <Calendar
            key={isDark ? "dark" : "light"} // Force re-render on theme change
            markedDates={markedDates}
            onDayPress={handleDateSelect}
            style={{ borderRadius: 12 }}
            theme={{
              calendarBackground: theme.surface,
              textSectionTitleColor: theme.textTertiary,
              dayTextColor: theme.textPrimary,
              monthTextColor: theme.textPrimary,
              arrowColor: theme.textSecondary,
              todayTextColor: theme.accent,
              selectedDayBackgroundColor: theme.accent,
              selectedDayTextColor: "#fff",
              textDisabledColor: theme.textQuaternary,
              dotColor: theme.accent,
              selectedDotColor: "#fff",
              textMonthFontSize: 17,
              textMonthFontWeight: "700",
              textDayFontSize: 15,
              textDayHeaderFontSize: 11,
              textDayHeaderFontWeight: "600",
            }}
          />
        </View>

        {/* Trips for the selected date */}
        {availableTrips.length > 0 && (
          <View className="mt-6">
            <BookingSection title="Available departures" icon="time-outline" />
            {availableTrips.map((trip, index) => {
              const route = trip.route
                ?.replace("_", " → ")
                .replace("stockholm", "Stockholm")
                .replace("goteborg", "Göteborg")
                .replace("malmo", "Malmö")
                .replace("tunis", "Tunis");
              const departure = new Date(trip.departureTime).toLocaleTimeString(currentDateLocale(), {
                hour: "2-digit",
                minute: "2-digit",
              });
              return (
                <View key={index} style={{ marginBottom: spacing.sm }}>
                  <BookingChoice
                    selected={selectedTrip === trip}
                    onPress={() => setSelectedTrip(trip)}
                    title={route || "Unknown route"}
                    subtitle={`${departure} · ${trip.vehicle?.replace("_", " ") || "Unknown"}`}
                  >
                    <CapacityCard
                      capacity={trip.capacity}
                      available={trip.availableCapacity}
                      tone={isDark ? "dark" : "light"}
                      compact
                    />
                  </BookingChoice>
                </View>
              );
            })}
          </View>
        )}


        {/* Customer Information */}
        {selectedTrip && (
          <>
            <BookingSection title="Sender information" />

            <BookingInput
              label="Full name"
              required
              placeholder="Your name"
              value={customerName}
              onChangeText={setCustomerName}
            />

            <BookingInput
              label="Phone number"
              required
              placeholder="070-123 45 67"
              keyboardType="phone-pad"
              value={customerPhone}
              onChangeText={setCustomerPhone}
            />

            <BookingInput
              label="Email"
              hint="Optional"
              placeholder="your@email.com"
              keyboardType="email-address"
              value={customerEmail}
              onChangeText={setCustomerEmail}
            />

            {/* Recipient Information */}
            <BookingSection title="Recipient information" />

            <BookingInput
              label="Recipient name"
              required
              placeholder="Recipient name"
              value={recipientName}
              onChangeText={setRecipientName}
            />

            <BookingInput
              label="Recipient phone"
              required
              placeholder="070-123 45 67"
              keyboardType="phone-pad"
              value={recipientPhone}
              onChangeText={setRecipientPhone}
            />

            <BookingSection title="Shipment details" subtitle="Category and weight" icon="cube-outline" />

            <ShippingCategoryCheckbox
              isDark={isDark}
              selectedCategories={selectedCategories}
              setSelectedCategories={setSelectedCategories}
            />
            <BookingInput
              label="Weight (kg)"
              required
              placeholder="E.g. 10"
              value={kg}
              onChangeText={setKg}
              keyboardType="numeric"
            />

            <BookingSection title="Payment method" icon="wallet-outline" />
                  <PaymentMethodPicker
                    value={paymentMethod}
                    onChange={setPaymentMethod}
                    points={walletPoints}
                    pointsUsed={pointsToUse}
                    onPointsChange={(value: number) => setPointsToUse(clampCombinedPoints(value, getBasePrice(), walletPoints))}
                    requiredPoints={pointsForSek(getBasePrice())}
                    cashLabel="Cash on delivery"
                    cashHint="Pay when your parcel is delivered"
                    cardHint="Pay securely by card now"
                  />

            <BookingSummary
              rows={[{ label: "Base price", value: (kg ? calculateTotal() : 0) + " SEK" }]}
              total={(kg ? calculateTotal() : 0) + " SEK"}
            />

          </>
        )}
      </BookingScroll>

      {selectedTrip && (
        <BookingFooter total={(kg ? calculateTotal() : 0) + " SEK"}>
            {/* Booking button */}
            {paymentMethod === "stripe" ||
            (paymentMethod === "combined" && calculateTotal() > 0) ? (
              <PaymentStripeJS
                amount={calculateTotal()}
                points={calculateTotal() * 10}
                isDark={isDark}
                service="Shipping"
                customText={`${translateNow("Pay", language)} ${calculateTotal()} SEK ${translateNow("for", language)} ${translateNow("Shipping", language)}`}
                customStyle={{
                  backgroundColor: isDark ? "#1e1e1e" : "#ffffff",
                  borderWidth: 1,
                  borderColor: isDark ? "#3C3C3E" : "#E5E5E5",
                }}
                disabled={
                  !selectedTrip ||
                  selectedCategories.length === 0 ||
                  !kg ||
                  !customerName.trim() ||
                  !customerPhone.trim() ||
                  !recipientName.trim() ||
                  !recipientPhone.trim()
                }
                onPaymentSuccess={async (
                  purchasedPoints: number,
                  amountPaid: number
                ) => {
                  await handleBooking();
                }}
              />
            ) : (
              <PrimaryButton
                label="Confirm booking"
                onPress={handleBooking}
                disabled={
                  !selectedTrip ||
                  selectedCategories.length === 0 ||
                  !kg ||
                  !customerName.trim() ||
                  !customerPhone.trim() ||
                  !recipientName.trim() ||
                  !recipientPhone.trim()
                }
              />
            )}
          <BookingFooterNote text="Secure payment • 24/7 support • Professional service" />
        </BookingFooter>
      )}
    </BookingScreen>
  );
}

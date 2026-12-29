import PaymentStripeJS from "@/app/components/PaymentStripeJS";
import { ONLINE_PAYMENTS_ENABLED, ONLINE_PAYMENTS_UNAVAILABLE_MESSAGE } from "@/app/config/onlinePayments";
import {
  BookingScreen,
  BookingScroll,
  BookingSection,
  BookingInput,
  BookingPickerField,
  BookingToggle,
  PaymentMethodPicker,
  BookingSummary,
  BookingFooter,
  BookingFooterNote,
} from "@/app/components/booking/BookingKit";
import { AutoText } from "@/app/components/ui/AutoText";
import Input from "@/app/components/ui/Input";
import { useTheme } from "@/app/context/ThemeContext";
import { nativeNotifyAPI } from "@/app/services/nativeNotifyApi";
import {
  TaxiOrderData,
  TaxiOrderService,
} from "@/app/services/taxiOrderService";
import { showAlert } from "@/app/utils/showAlert";
import { useAuth, useUser } from "@clerk/clerk-expo";
import { Ionicons } from "@expo/vector-icons";
import AppIcon from "@/app/components/ui/AppIcon";
import PrimaryButton from "@/app/components/ui/PrimaryButton";
import DateTimePicker from "@react-native-community/datetimepicker";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { currentDateLocale } from "@/app/lib/time";
import { useLanguage } from "@/app/hooks/useLanguage";
import { translateNow } from "@/app/hooks/useTranslation";
import { getClerkProfileFields, getCanonicalUserId } from "@/app/utils/clerkUser";
import { BookingQuote, pointsApi, TaxiQuoteInput } from "@/app/services/pointsApi";
import { useWalletBalance } from "@/app/hooks/useWalletBalance";
import {
  clampCombinedPoints,
  createBookingIdempotencyKey,
  getBookingDisplayTotal,
  getPointsUsedForPayment,
  pointsForSek,
  sekForPoints,
} from "@/app/utils/bookingPoints";
import {
  showInsufficientPointsAlert,
  showPointsPaymentError,
} from "@/app/utils/pointsAlerts";
import {
  Platform,
  SafeAreaView,
  ScrollView,
  TouchableOpacity,
  View,
} from "react-native";

export default function Taxi() {
  const { resolvedTheme } = useTheme();
  const { language } = useLanguage();
  const isDark = resolvedTheme === "dark";
  const router = useRouter();
  const { getToken } = useAuth();
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const { user } = useUser();
  const userId = getCanonicalUserId(user);

  const [pickup, setPickup] = useState("");
  const [dropoff, setDropoff] = useState("");
  const [date, setDate] = useState(new Date());
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [time, setTime] = useState(new Date());
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [passengers, setPassengers] = useState("1");
  const [passengerName, setPassengerName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [isRoundTrip, setIsRoundTrip] = useState(false);
  const [returnDate, setReturnDate] = useState(new Date());
  const [showReturnDatePicker, setShowReturnDatePicker] = useState(false);
  const [returnTime, setReturnTime] = useState(new Date());
  const [showReturnTimePicker, setShowReturnTimePicker] = useState(false);
  const [notes, setNotes] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [estimatedPrice, setEstimatedPrice] = useState(0);
  const [quote, setQuote] = useState<BookingQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(true);
  const quoteSequence = useRef(0);
  const [paymentMethod, setPaymentMethod] = useState<
    "stripe" | "points" | "combined" | "cash"
  >("cash");
  const [pointsToUse, setPointsToUse] = useState(0);
  const {
    points: walletPoints,
    setPoints: setWalletPoints,
    refresh: refreshWallet,
  } = useWalletBalance();

  // Refresh the authoritative wallet whenever the booking screen regains focus.
  useFocusEffect(
    useCallback(() => {
      void refreshWallet();
    }, [refreshWallet]),
  );

  // Pre-fill user information from Clerk; the wallet hook loads the
  // authoritative server balance.
  useEffect(() => {
    if (user) {
      const { fullName, phoneNumber } = getClerkProfileFields(user);
      const emailAddress = user.primaryEmailAddress?.emailAddress || "";

      if (fullName && !passengerName) setPassengerName(fullName);
      if (phoneNumber && !phone) setPhone(phoneNumber);
      if (emailAddress && !email) setEmail(emailAddress);
    }
  }, [user]);

  // Show the local estimate immediately, then replace it with the
  // server-authorized quote. Payment and order storage use only the quote.
  useEffect(() => {
    const distance = 15; // km - placeholder, should use maps API in production
    const scheduledDateTime = date
      ? new Date(
          date.getFullYear(),
          date.getMonth(),
          date.getDate(),
          time.getHours(),
          time.getMinutes()
        ).toISOString()
      : undefined;
    const passengerCount = parseInt(passengers) || 1;
    const localPrice = TaxiOrderService.calculateTaxiPrice(
      distance,
      isRoundTrip,
      scheduledDateTime,
      passengerCount
    );
    setEstimatedPrice(localPrice);
    setQuote(null);
    setQuoteLoading(true);
    const sequence = ++quoteSequence.current;

    if (!scheduledDateTime) {
      setQuoteLoading(false);
      return;
    }

    pointsApi
      .getBookingQuote(getTokenRef.current, {
        service: "taxi",
        scheduledDateTime,
        timezoneOffsetMinutes: new Date().getTimezoneOffset(),
        isRoundTrip,
        passengers: passengerCount,
      })
      .then((serverQuote) => {
        if (sequence !== quoteSequence.current) return;
        setQuote(serverQuote);
        setEstimatedPrice(serverQuote.amountSek);
      })
      .catch((error) => {
        if (sequence !== quoteSequence.current) return;
        console.warn("Could not load server booking quote:", error);
        setQuote(null);
      })
      .finally(() => {
        if (sequence === quoteSequence.current) setQuoteLoading(false);
      });
  }, [isRoundTrip, date, time, passengers]);

  const handlePointsChange = (points: string) => {
    const pointsNum = parseInt(points, 10) || 0;
    setPointsToUse(clampCombinedPoints(pointsNum, estimatedPrice, walletPoints));
  };

  const getFinalPrice = () =>
    getBookingDisplayTotal(paymentMethod, estimatedPrice, pointsToUse);

  type PaymentResult = {
    success: boolean;
    pointsSpent?: number;
    spendTransactionId?: string;
    errorShown?: boolean;
  };

  // Real payment processing function
  const processPayment = async (
    method: string,
    amount: number,
    bookingQuote: BookingQuote | null,
    bookingParams: TaxiQuoteInput,
  ): Promise<PaymentResult> => {
    console.log(`Processing ${method} payment for ${amount} SEK`);

    if (!ONLINE_PAYMENTS_ENABLED && (method === "stripe" || method === "combined")) {
      showAlert("Online payments unavailable", ONLINE_PAYMENTS_UNAVAILABLE_MESSAGE);
      return { success: false, errorShown: true };
    }

    if (method === "cash") {
      // Cash payment - no processing needed, payment collected by driver
      return { success: true };
    }

    if (method === "points") {
      // Points payment - pay the full booking price in points.
      const pointsNeeded = bookingQuote?.pointsRequired ?? pointsForSek(amount);
      const idempotencyKey = createBookingIdempotencyKey("taxi_spend");
      console.log(`Deducting ${pointsNeeded} points from user`);

      try {
        if (!user) {
          showAlert("Error", "You must be signed in to book.");
          return { success: false, errorShown: true };
        }
        if (!bookingQuote) {
          showAlert("Error", "Could not verify the current price. Please try again.");
          return { success: false, errorShown: true };
        }

        const spendRes = await pointsApi.spendPoints(
          getToken,
          pointsNeeded,
          "Taxibokning med poäng",
          {
            idempotencyKey,
            amountSek: amount,
            mode: "full",
            quoteId: bookingQuote.quoteId,
            service: "taxi",
            bookingParams,
          },
        );
        setWalletPoints(spendRes.points);
        await user.reload().catch(() => {});

        console.log(
          `Points payment successful: ${pointsNeeded} points deducted`
        );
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
      // Combined payment - use the entered points amount for display and debit.
      const combinedPoints = clampCombinedPoints(pointsToUse, amount, walletPoints);
      if (combinedPoints <= 0) {
        showAlert("Error", "Enter the points you want to use for this payment.");
        return { success: false, errorShown: true };
      }
      const pointsValue = sekForPoints(combinedPoints);
      const remainingAmount = Math.max(0, amount - pointsValue);
      const idempotencyKey = createBookingIdempotencyKey("taxi_combined_spend");

      console.log(
        `Combined payment: ${pointsValue} SEK with points, ${remainingAmount} SEK with Stripe`
      );

      // First deduct points
      try {
        if (!user) {
          showAlert("Error", "You must be signed in to book.");
          return { success: false, errorShown: true };
        }

        const spendRes = await pointsApi.spendPoints(
          getToken,
          combinedPoints,
          "Taxibokning (delbetalning med poäng)",
          {
            idempotencyKey,
            amountSek: amount,
            mode: "partial",
            ...(bookingQuote
              ? {
                  quoteId: bookingQuote.quoteId,
                  service: "taxi",
                  bookingParams,
                }
              : {}),
          },
        );
        setWalletPoints(spendRes.points);
        console.log(`Points deducted: ${combinedPoints} points`);

        // Then process Stripe payment for remaining amount
        if (remainingAmount > 0) {
                      const stripeResult = await processPayment("stripe", remainingAmount, bookingQuote, bookingParams);
          if (!stripeResult.success) {
            const refundRes = await pointsApi
              .refundPoints(
                getToken,
                combinedPoints,
                "Återbetalning efter avbruten Stripe-betalning",
                {
                  idempotencyKey: createBookingIdempotencyKey("taxi_combined_refund"),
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
        // Web Stripe implementation
        try {
          const { loadStripe } = require("@stripe/stripe-js");
          const stripeKey = process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY;
          const stripe = stripeKey ? await loadStripe(stripeKey) : null;

          if (!stripe) {
            showAlert("Error", "Stripe is not available on web");
            return { success: false, errorShown: true };
          }

          const { getBestServerURL } = await import("@/app/config/stripe");
          const serverUrl = await getBestServerURL();

          const response = await fetch(`${serverUrl}/create-checkout-session`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              amount,
              currency: "sek",
              successUrl: window.location.origin + "/success",
              cancelUrl: window.location.origin + "/cancel",
              isDark: isDark,
            }),
          });

          if (!response.ok) {
            const errorText = await response.text();
            console.error("Server error response:", errorText);
            throw new Error(`Server error: ${response.status} - ${errorText}`);
          }

          const data = await response.json();
          console.log("Checkout session created:", data);

          const { error } = await stripe.redirectToCheckout({
            sessionId: data.sessionId,
          });

          if (error) {
            console.error("Stripe redirect error:", error);
            showAlert("Payment failed", error.message);
            return { success: false, errorShown: true };
          }

          console.log("Stripe web payment successful");
          return { success: true };
        } catch (error: any) {
          console.error("Stripe web payment failed:", error);
          showAlert("Error", "Payment failed: " + error.message);
          return { success: false, errorShown: true };
        }
      }

      // Stripe payment - use existing Payment component logic
      try {
        // Get server URL
        const { getBestServerURL } = await import("@/app/config/stripe");
        const serverUrl = await getBestServerURL();

        // Fetch payment sheet params
        const response = await fetch(`${serverUrl}/payment-sheet`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ amount, currency: "sek" }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error("Server error response:", errorText);
          throw new Error(`Server error: ${response.status} - ${errorText}`);
        }

        // Since Stripe is not available on web, just show message
        console.log("Stripe payment not available on web");
        return { success: false, errorShown: true };
      } catch (error: any) {
        console.error("Stripe payment error:", error);
        return { success: false, errorShown: true };
      }
    }

    return { success: false, errorShown: true };
  };

  // Send order confirmation notification
  const sendOrderConfirmationNotification = async (
    userId: string,
    orderData: TaxiOrderData
  ) => {
    try {
      const notificationPayload = {
        title: "Taxi booking confirmed! 🚕",
        message: `Your taxi from ${orderData.pickupAddress} to ${orderData.destinationAddress} is booked for ${new Date(orderData.scheduledDateTime).toLocaleString("en-GB")}. Total price: ${orderData.totalPrice} SEK (${orderData.paymentMethod === "cash" ? "Cash payment" : "Prepaid"}).`,
        subID: userId,
        pushData: {
          orderId: "new-order", // This would be the actual order ID
          type: "taxi_booking_confirmed",
          paymentMethod: orderData.paymentMethod,
        },
      };

      const result =
        await nativeNotifyAPI.sendNotification(notificationPayload);
      if (result.success) {
        console.log("Order confirmation notification sent successfully");
      } else {
        console.error(
          "Failed to send order confirmation notification:",
          result.error
        );
      }
    } catch (error) {
      console.error("Error sending order confirmation notification:", error);
    }
  };

  const handleDateChange = (event: any, selectedDate?: Date) => {
    setShowDatePicker(Platform.OS === "ios");
    if (selectedDate) setDate(selectedDate);
  };

  const handleTimeChange = (event: any, selectedTime?: Date) => {
    setShowTimePicker(Platform.OS === "ios");
    if (selectedTime) setTime(selectedTime);
  };

  const handleReturnDateChange = (event: any, selectedDate?: Date) => {
    setShowReturnDatePicker(Platform.OS === "ios");
    if (selectedDate) setReturnDate(selectedDate);
  };

  const handleReturnTimeChange = (event: any, selectedTime?: Date) => {
    setShowReturnTimePicker(Platform.OS === "ios");
    if (selectedTime) setReturnTime(selectedTime);
  };

  const handleConfirmBooking = async () => {
    if (!userId) {
      showAlert("Error", "You must be signed in to book.");
      return;
    }

    // Required field validation
    if (!pickup || !dropoff || !passengerName || !phone || !passengers) {
      showAlert("Error", "Please fill in all required fields.");
      return;
    }

    // Passenger count validation (1-4 as per schema)
    const passengerCount = parseInt(passengers);
    if (isNaN(passengerCount) || passengerCount < 1 || passengerCount > 4) {
      showAlert("Error", "Passengers must be between 1 and 4.");
      return;
    }

    // Date validation - ensure not in the past
    const now = new Date();
    const scheduledDateTime = new Date(date);
    scheduledDateTime.setHours(time.getHours(), time.getMinutes(), 0, 0);

    if (scheduledDateTime <= now) {
      showAlert("Error", "Booking time must be in the future.");
      return;
    }

    // Round trip validation
    if (isRoundTrip) {
      if (!returnDate || !returnTime) {
        showAlert(
          "Error",
          "Please select a return date and time for round trips."
        );
        return;
      }

      const returnDateTime = new Date(returnDate);
      returnDateTime.setHours(
        returnTime.getHours(),
        returnTime.getMinutes(),
        0,
        0
      );

      if (returnDateTime <= scheduledDateTime) {
        showAlert("Error", "Return time must be after pickup time.");
        return;
      }
    }

    // Email validation if provided
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      showAlert("Error", "Invalid email address.");
      return;
    }

    const bookingParams: TaxiQuoteInput = {
      service: "taxi",
      scheduledDateTime: scheduledDateTime.toISOString(),
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
      isRoundTrip,
      passengers: passengerCount,
    };

    // Confirm against a fresh server quote. If the payable amount changed
    // after it was shown, never deduct silently: require explicit reconfirmation.
    let freshQuote: BookingQuote;
    try {
      freshQuote = await pointsApi.getBookingQuote(getToken, bookingParams);
    } catch (error) {
      console.warn("Could not verify booking quote:", error);
      showAlert("Error", "Could not verify the current price. Please try again.");
      return;
    }

    // Always reload the authoritative wallet before confirmation. Another
    // device may have changed the balance since this screen opened.
    const walletSnapshot = await refreshWallet();
    if (!walletSnapshot) {
      showAlert("Error", "Could not load your current points balance. Please try again.");
      return;
    }
    if (
      paymentMethod === "points" &&
      walletSnapshot.points < freshQuote.pointsRequired
    ) {
      showInsufficientPointsAlert(
        walletSnapshot.points,
        freshQuote.pointsRequired,
        language,
      );
      return;
    }

    if (
      !quote ||
      freshQuote.amountSek !== quote.amountSek ||
      freshQuote.pointsRequired !== quote.pointsRequired
    ) {
      const previousAmount = quote?.amountSek ?? estimatedPrice;
      const previousPoints =
        quote?.pointsRequired ?? pointsForSek(estimatedPrice);
      setQuote(freshQuote);
      setEstimatedPrice(freshQuote.amountSek);
      showAlert(
        "Price updated",
        `The booking price changed from ${previousAmount} SEK (${previousPoints} points) to ${freshQuote.amountSek} SEK (${freshQuote.pointsRequired} points). Confirm the new total to continue.`,
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Confirm",
            onPress: () => {
              void submitBooking(freshQuote, bookingParams);
            },
          },
        ]
      );
      return;
    }

    await submitBooking(freshQuote, bookingParams);
  };

  const submitBooking = async (
    bookingQuote: BookingQuote,
    bookingParams: TaxiQuoteInput,
  ) => {
    setIsLoading(true);
    let paymentResult: PaymentResult = { success: true };

    const rollbackPoints = async () => {
      if (!paymentResult.spendTransactionId || !paymentResult.pointsSpent) return true;
      try {
        const refundRes = await pointsApi.refundPoints(
          getToken,
          paymentResult.pointsSpent,
          "Återbetalning efter misslyckad bokning",
          {
            idempotencyKey: createBookingIdempotencyKey("taxi_refund"),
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
      const scheduledDateTime = new Date(bookingParams.scheduledDateTime);

      const estimatedDistance = 15;
      // Payment and order storage use the exact server-authorized quote.
      const totalPrice = bookingQuote.amountSek;

      // Handle payment processing based on method
      if (paymentMethod !== "cash") {
        // For non-cash payments, process payment before creating order
        console.log(
          `Processing ${paymentMethod} payment for ${totalPrice} SEK`
        );
        paymentResult = await processPayment(
          paymentMethod,
          totalPrice,
          bookingQuote,
          bookingParams,
        );
        if (!paymentResult.success) {
          setIsLoading(false);
          return;
        }
        console.log(`${paymentMethod} payment successful`);
      }
      // For cash payment, no processing needed - payment will be collected by driver

      const pointsUsedForOrder =
        paymentResult.pointsSpent ??
        (paymentMethod === "points"
          ? bookingQuote.pointsRequired
          : getPointsUsedForPayment(paymentMethod, totalPrice, pointsToUse));

      const orderData: TaxiOrderData = {
        userId,
        customerInfo: {
          name: passengerName,
          phone,
          email: email || undefined,
        },
        pickupAddress: pickup,
        destinationAddress: dropoff,
        scheduledDateTime: scheduledDateTime.toISOString(),
        numberOfPassengers: bookingParams.passengers,
        isRoundTrip: bookingParams.isRoundTrip,
        returnDateTime: isRoundTrip
          ? (() => {
              const returnDateTime = new Date(returnDate);
              returnDateTime.setHours(
                returnTime.getHours(),
                returnTime.getMinutes(),
                0,
                0
              );
              return returnDateTime.toISOString();
            })()
          : undefined,
        estimatedDistance,
        totalPrice,
        paymentMethod,
        pointsUsed: pointsUsedForOrder,
        notes: notes || undefined,
      };

      const result = await TaxiOrderService.createTaxiOrder(orderData);

      if (result.success) {
        // Send notification to user
        await sendOrderConfirmationNotification(userId, orderData);

        showAlert(
          "Booking confirmed",
          "Your taxi is booked! You will receive a confirmation soon."
        );
        // Reset form
        setPickup("");
        setDropoff("");
        setPassengerName("");
        setPhone("");
        setEmail("");
        setPassengers("1");
        setNotes("");
        setIsRoundTrip(false);
        setPaymentMethod("cash");
        router.back();
      } else {
        const refunded = await rollbackPoints();
        showAlert(
          "Booking failed",
          `${result.error || "Could not create booking. Please try again."}${refunded ? "" : " Points refund is pending. Please contact support."}`
        );
      }
    } catch (error: any) {
      console.error("Booking error:", error);
      const refunded = await rollbackPoints();
      showAlert(
        "Error",
        `${error?.message || "Something went wrong. Please try again."}${refunded ? "" : " Points refund is pending. Please contact support."}`
      );
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <BookingScreen title="Airport taxi" subtitle="Reliable airport transfer">

      {/* Form */}
      <BookingScroll>
        <BookingSection title="Contact details" subtitle="We use these details to confirm your booking" icon="person-outline" />

        {/* Passenger Name */}
        <BookingInput
          label="Booking name"
          required
          placeholder="E.g. John Doe"
          value={passengerName}
          onChangeText={setPassengerName}
        />
        <AutoText
          className={`text-xs mb-4 ${isDark ? "text-gray-500" : "text-gray-400"}`}
        >
          Details are filled automatically from your profile
        </AutoText>

        {/* Phone */}
        <BookingInput
          label="Phone number"
          required
          placeholder="E.g. +46 70 123 45 67"
          value={phone}
          onChangeText={setPhone}
          keyboardType="phone-pad"
        />

        {/* Email */}
        <BookingInput
          label="Email address"
          placeholder="E.g. john@example.com"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
        />

        <BookingSection title="Trip details" icon="car-outline" />

        {/* Pickup */}
        <BookingInput
          label="Pickup location"
          required
          placeholder="E.g. Arlanda, Stockholm"
          value={pickup}
          onChangeText={setPickup}
        />

        {/* Drop-off */}
        <BookingInput
          label="Destination"
          required
          placeholder="E.g. Bromma, Stockholm"
          value={dropoff}
          onChangeText={setDropoff}
        />

        <BookingSection title="Schedule" icon="calendar-outline" />

        {/* Date picker */}
        <BookingPickerField
          label="Date"
          icon="calendar-outline"
          onPress={() => setShowDatePicker(!showDatePicker)}
        >
          {date.toLocaleDateString(currentDateLocale())}
        </BookingPickerField>
        {showDatePicker && (
          <DateTimePicker
            value={date}
            mode="date"
            locale={currentDateLocale(language).replace("-", "_")}
            display={Platform.OS === "ios" ? "spinner" : "default"}
            themeVariant={isDark ? "dark" : "light"}
            textColor={isDark ? "#fff" : "#000"} // iOS only
            onChange={handleDateChange}
          />
        )}

        {/* Time picker */}
        <BookingPickerField
          label="Time"
          icon="time-outline"
          onPress={() => setShowTimePicker(!showTimePicker)}
        >
          {time.toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          })}
        </BookingPickerField>
        {showTimePicker && (
          <DateTimePicker
            value={time}
            mode="time"
            locale={currentDateLocale(language).replace("-", "_")}
            display={Platform.OS === "ios" ? "spinner" : "default"}
            themeVariant={isDark ? "dark" : "light"}
            textColor={isDark ? "#fff" : "#000"} // iOS only
            onChange={handleTimeChange}
          />
        )}

        {/* Passengers */}
        <BookingInput
          label="Passengers (1-4)"
          required
          placeholder="1"
          value={passengers}
          onChangeText={(text) => {
          // Only allow numbers 1-4
          const num = parseInt(text);
          if (text === "" || (num >= 1 && num <= 4)) {
          setPassengers(text);
          }
          }}
          keyboardType="numeric"
          maxLength={1}
        />

        <BookingToggle label="Round trip" value={isRoundTrip} onChange={setIsRoundTrip} />

        {/* Return Date/Time - only show if round trip */}
        {isRoundTrip && (
          <>
            <BookingPickerField
              label="Return date"
              required
              icon="calendar-outline"
              onPress={() => setShowReturnDatePicker(!showReturnDatePicker)}
            >
              {returnDate.toLocaleDateString(currentDateLocale())}
            </BookingPickerField>
            {showReturnDatePicker && (
              <DateTimePicker
                value={returnDate}
                mode="date"
                locale={currentDateLocale(language).replace("-", "_")}
                display={Platform.OS === "ios" ? "spinner" : "default"}
                themeVariant={isDark ? "dark" : "light"}
                textColor={isDark ? "#fff" : "#000"}
                onChange={handleReturnDateChange}
              />
            )}

            <BookingPickerField
              label="Return time"
              required
              icon="time-outline"
              onPress={() => setShowReturnTimePicker(!showReturnTimePicker)}
            >
              {returnTime.toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
              })}
            </BookingPickerField>
            {showReturnTimePicker && (
              <DateTimePicker
                value={returnTime}
                mode="time"
                locale={currentDateLocale(language).replace("-", "_")}
                display={Platform.OS === "ios" ? "spinner" : "default"}
                themeVariant={isDark ? "dark" : "light"}
                textColor={isDark ? "#fff" : "#000"}
                onChange={handleReturnTimeChange}
              />
            )}
          </>
        )}

        <BookingSection title="Additional information" icon="create-outline" />
        <BookingInput
          label="Special requests or instructions"
          hint="Child seat, extra luggage, access codes…"
          placeholder="Anything the driver should know?"
          value={notes}
          onChangeText={setNotes}
          multiline
          numberOfLines={3}
        />

        <BookingSection title="Payment method" icon="wallet-outline" />
              <PaymentMethodPicker
                value={paymentMethod}
                onChange={setPaymentMethod}
                points={walletPoints}
                pointsUsed={pointsToUse}
                onPointsChange={(value) => handlePointsChange(String(value))}
                requiredPoints={pointsForSek(estimatedPrice)}
                cashLabel="Cash on pickup"
                cashHint="Pay the driver when you are picked up"
                cardHint="Pay securely by card now"
              />

        <BookingSummary
          rows={[{ label: "Base price", value: estimatedPrice + " SEK" }]}
          total={getFinalPrice() + " SEK"}
        />

      </BookingScroll>

      <BookingFooter total={getFinalPrice() + " SEK"}>
        {/* Confirm Booking */}
        {paymentMethod === "stripe" ||
        (paymentMethod === "combined" && getFinalPrice() > 0) ? (
          <PaymentStripeJS
            amount={getFinalPrice()}
            points={getFinalPrice() * 10}
            isDark={isDark}
            service="Taxi"
            customText={`${translateNow("Pay", language)} ${getFinalPrice()} SEK ${translateNow("for", language)} ${translateNow("Taxi", language)}`}
           
            customStyle={{
              backgroundColor: isDark ? "#1e1e1e" : "#ffffff",
              borderWidth: 1,
              borderColor: isDark ? "#3C3C3E" : "#E5E5E5",
            }}
            disabled={
              !pickup.trim() ||
              !dropoff.trim() ||
              !passengerName.trim() ||
              !phone.trim() ||
              !passengers.trim() ||
              parseInt(passengers) < 1 ||
              parseInt(passengers) > 4
            }
            onPaymentSuccess={async (
              purchasedPoints: number,
              amountPaid: number
            ) => {
              await handleConfirmBooking();
            }}
          />
        ) : (
          <PrimaryButton
            label={isLoading ? "Creating booking..." : "Book taxi"}
            onPress={handleConfirmBooking}
            loading={isLoading}
            disabled={
              isLoading ||
              quoteLoading ||
              !quote ||
              !pickup.trim() ||
              !dropoff.trim() ||
              !passengerName.trim() ||
              !phone.trim() ||
              !passengers.trim() ||
              parseInt(passengers) < 1 ||
              parseInt(passengers) > 4
            }
          />
        )}
        <BookingFooterNote text="Secure payment • 24/7 support • Professional drivers" />
      </BookingFooter>

    </BookingScreen>
  );
}

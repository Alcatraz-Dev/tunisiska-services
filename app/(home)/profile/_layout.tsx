import { useEffect } from "react";
import { ActivityIndicator, View } from "react-native";
import { Stack, useRouter, useSegments } from "expo-router";
import { useAdminAccess } from "@/app/hooks/useAdminAccess";
import { shouldRedirectFromAdminRoute } from "@/app/utils/adminAccessState";
import { useThemeColors } from "@/app/theme";

const ADMIN_ROUTES = new Set([
  "admin-dashboard",
  "admin-manage",
  "admin-form",
  "admin-history",
  "admin-notifications",
  "admin-backup",
  "admin-users",
  "admin-shipping-orders",
  "admin-taxi-orders",
  "admin-announcements",
  "admin-whatsapp",
  "admin-support",
  "admin-help-support",
  "admin-invite-customers",
]);

export default function ProfileLayout() {
  const segments = useSegments();
  const router = useRouter();
  const colors = useThemeColors();
  const { isAdmin, loading } = useAdminAccess();
  const isAdminRoute = segments.some((segment) => ADMIN_ROUTES.has(segment));
  const shouldRedirect = shouldRedirectFromAdminRoute(isAdminRoute, loading, isAdmin);

  // The single navigation guard for admin routes. It redirects only after the
  // server check has finished with a non-admin result; a background re-check
  // of an admin never redirects or unmounts the screen in use.
  useEffect(() => {
    if (shouldRedirect) {
      router.replace("/(tabs)/profile");
    }
  }, [shouldRedirect, router]);

  if (isAdminRoute && loading) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.canvas, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  if (isAdminRoute && !isAdmin) {
    return <View style={{ flex: 1, backgroundColor: colors.canvas }} />;
  }

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="admin-dashboard/index" />
      <Stack.Screen name="admin-manage/index" />
      <Stack.Screen name="admin-form/index" />
      <Stack.Screen name="admin-history" />
      <Stack.Screen name="admin-notifications/index" />
      <Stack.Screen name="admin-backup/index" />
      <Stack.Screen name="admin-whatsapp/index" />
      <Stack.Screen name="admin-support/index" />
      <Stack.Screen name="admin-invite-customers/index" />
    </Stack>
  );
}

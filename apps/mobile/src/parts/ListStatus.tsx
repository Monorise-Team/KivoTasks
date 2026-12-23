import { Banner, Skeleton, useMobileTheme, type BannerProps } from "@monorise-team/mobile/ui";
import { ActivityIndicator, StyleSheet, View } from "react-native";

/** Szkielet listy przed pierwszą odpowiedzią serwera. */
export function ListSkeleton({ label, rows = 6 }: { label: string; rows?: number }) {
  return (
    <View accessible aria-busy aria-label={label} style={styles.skeleton}>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} style={styles.row} />
      ))}
    </View>
  );
}

/** Komunikat na karcie z marginesem listy. */
export function ListBanner(props: BannerProps) {
  return (
    <View style={styles.banner}>
      <Banner {...props} />
    </View>
  );
}

/** Koniec listy, gdy wczytuje się następna strona. */
export function LoadingMore({ visible }: { visible: boolean }) {
  const { colors } = useMobileTheme();
  return visible ? (
    <ActivityIndicator color={colors.textMuted} style={styles.more} accessibilityLabel="Wczytywanie" />
  ) : null;
}

const styles = StyleSheet.create({
  skeleton: { padding: 16, gap: 12 },
  row: { height: 48 },
  banner: { padding: 12 },
  more: { padding: 16 },
});

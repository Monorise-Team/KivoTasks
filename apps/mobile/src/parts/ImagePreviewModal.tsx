import type { IssueAttachment } from "@kivotasks/client";
import { AppText, Button, mobileTheme, useMobileTheme } from "@monorise-team/mobile/ui";
import X from "lucide-react-native/icons/x";
import { useEffect, useState } from "react";
import { ActivityIndicator, Image, Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { client } from "../api";
import { useAppState } from "../app-state";
import { arrayBufferToDataUri } from "../photo-helpers";

export interface ImagePreviewModalProps {
  attachment: IssueAttachment | null;
  onClose: () => void;
}

function ImagePreviewContent({ attachment, onClose }: { attachment: IssueAttachment; onClose: () => void }) {
  const { describeError } = useAppState();
  const theme = useMobileTheme();
  const insets = useSafeAreaInsets();
  const darkColors = mobileTheme(theme.name, "dark").colors;
  const [dataUri, setDataUri] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    client.attachments.content(attachment.id).then(
      (buffer) => {
        if (!cancelled) {
          setDataUri(arrayBufferToDataUri(buffer, attachment.contentType));
          setError(null);
        }
      },
      (reason: unknown) => {
        if (!cancelled) setError(describeError(reason));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attachment.id, attachment.contentType, describeError, retry]);

  return (
    <View
      style={[
        styles.backdrop,
        {
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
      ]}
    >
      <View style={styles.header}>
        <AppText numberOfLines={1} style={[styles.title, { color: darkColors.text }]}>
          {attachment.fileName}
        </AppText>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Zamknij podgląd"
          onPress={onClose}
          style={styles.closeButton}
        >
          <X size={24} color={darkColors.text} />
        </Pressable>
      </View>
      <View style={styles.body}>
        {dataUri ? (
          <Image
            source={{ uri: dataUri }}
            resizeMode="contain"
            style={styles.image}
            accessibilityLabel={attachment.fileName}
          />
        ) : error ? (
          <View style={styles.errorBox}>
            <AppText style={[styles.errorText, { color: darkColors.text }]}>{error}</AppText>
            <Button
              variant="outline"
              label="Spróbuj ponownie"
              onPress={() => {
                setError(null);
                setRetry((current) => current + 1);
              }}
            />
          </View>
        ) : (
          <ActivityIndicator color={darkColors.text} accessibilityLabel="Wczytywanie obrazu" />
        )}
      </View>
    </View>
  );
}

/**
 * Pełnoekranowy podgląd obrazu w pamięci. Nie przekazuje adresu HTTPS do `<Image>`,
 * bo React Native zapisywałby plik w pamięci podręcznej telefonu (ADR-0124).
 */
export function ImagePreviewModal({ attachment, onClose }: ImagePreviewModalProps) {
  return (
    <Modal
      visible={attachment !== null}
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      {attachment ? <ImagePreviewContent key={attachment.id} attachment={attachment} onClose={onClose} /> : null}
    </Modal>
  );
}

const styles = StyleSheet.create({
  // Czarne tło podglądu zdjęcia jest jedynym wyjątkiem od kolorów z motywu
  backdrop: { flex: 1, backgroundColor: "#000000" },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 16,
    paddingRight: 6,
    minHeight: 56,
  },
  title: { flex: 1, fontWeight: "500" },
  closeButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  body: { flex: 1, alignItems: "center", justifyContent: "center" },
  image: { width: "100%", height: "100%" },
  errorBox: { paddingHorizontal: 24, alignItems: "center", gap: 12 },
  errorText: { textAlign: "center" },
});

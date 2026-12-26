import { Banner, Button, OptionItem, Sheet, useMobileTheme } from "@monorise-team/mobile/ui";
import Camera from "lucide-react-native/icons/camera";
import ImageIcon from "lucide-react-native/icons/image";
import Settings from "lucide-react-native/icons/settings";
import { useState } from "react";
import { ActivityIndicator, Linking, StyleSheet, View } from "react-native";
import { pickGalleryPhotos, takePhoto, type PreparedPhoto } from "../photos";

export interface PhotoSourceSheetProps {
  open: boolean;
  remainingSlots: number;
  existingNames: ReadonlySet<string>;
  onPicked: (photos: readonly PreparedPhoto[]) => void;
  onClose: () => void;
}

function PhotoSourceContent({ remainingSlots, existingNames, onPicked, onClose }: Omit<PhotoSourceSheetProps, "open">) {
  const { colors } = useMobileTheme();
  const [busy, setBusy] = useState(false);
  const [cameraDenied, setCameraDenied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (source: "camera" | "gallery") => {
    if (busy) return;
    setBusy(true);
    setError(null);
    if (source === "camera") setCameraDenied(false);
    try {
      const result =
        source === "camera" ? await takePhoto(existingNames) : await pickGalleryPhotos(existingNames, remainingSlots);
      if (result.kind === "ok") {
        onClose();
        onPicked(result.photos);
      } else if (result.kind === "camera_denied") {
        setCameraDenied(true);
      } else if (result.kind === "error") {
        setError(result.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.content}>
      {cameraDenied ? (
        <View style={styles.notice}>
          <Banner
            tone="warning"
            message="KivoTasks nie ma dostępu do aparatu. Włącz dostęp w ustawieniach telefonu, aby robić zdjęcia do zadań."
          />
          <View style={styles.actions}>
            <Button
              size="sm"
              variant="outline"
              icon={Settings}
              label="Otwórz ustawienia telefonu"
              onPress={() => void Linking.openSettings()}
            />
          </View>
        </View>
      ) : null}
      {error ? (
        <View style={styles.notice}>
          <Banner tone="danger" message={error} />
        </View>
      ) : null}
      {busy ? (
        <View style={styles.busy}>
          <ActivityIndicator color={colors.textMuted} accessibilityLabel="Przygotowywanie zdjęć" />
        </View>
      ) : null}
      <OptionItem
        label="Zrób zdjęcie"
        leading={<Camera size={20} color={colors.textSecondary} />}
        disabled={busy}
        onPress={() => void run("camera")}
      />
      <OptionItem
        label="Wybierz z galerii"
        description={remainingSlots > 1 ? `Możesz wybrać do ${remainingSlots} zdjęć naraz.` : undefined}
        leading={<ImageIcon size={20} color={colors.textSecondary} />}
        disabled={busy}
        onPress={() => void run("gallery")}
      />
    </View>
  );
}

/** Arkusz wyboru źródła zdjęcia: aparat (zgoda na żądanie) albo galeria systemowa. */
export function PhotoSourceSheet({ open, remainingSlots, existingNames, onPicked, onClose }: PhotoSourceSheetProps) {
  return (
    <Sheet open={open} title="Dodaj zdjęcie" onClose={onClose}>
      {open ? (
        <PhotoSourceContent
          remainingSlots={remainingSlots}
          existingNames={existingNames}
          onPicked={onPicked}
          onClose={onClose}
        />
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 8 },
  notice: { paddingHorizontal: 16, paddingBottom: 8, gap: 8 },
  actions: { flexDirection: "row" },
  busy: { paddingVertical: 8 },
});

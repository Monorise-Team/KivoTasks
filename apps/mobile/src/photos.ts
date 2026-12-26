import { Directory, File, Paths } from "expo-file-system";
import { ImageManipulator, SaveFormat, type ImageRef } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import {
  computeResizedDimensions,
  isUriInCacheDirectory,
  MAX_PHOTO_DIMENSION,
  MAX_PHOTOS_PER_PICK,
  nextPhotoFileName,
  PHOTO_COMPRESS_QUALITY,
} from "./photo-helpers";

/** Zdjęcie przygotowane w katalogu podręcznym aplikacji, gotowe do wysłania. */
export interface PreparedPhoto {
  readonly id: string;
  readonly fileName: string;
  readonly file: File;
  readonly uri: string;
  readonly width: number;
  readonly height: number;
}

export type PickPhotosResult =
  | { readonly kind: "ok"; readonly photos: readonly PreparedPhoto[] }
  | { readonly kind: "canceled" }
  | { readonly kind: "camera_denied" }
  | { readonly kind: "error"; readonly message: string };

const photosDirectory = () => new Directory(Paths.cache, "photos");

/** Usuwa wyłącznie plik położony w katalogu podręcznym aplikacji (nigdy z galerii). */
function deleteCacheFile(uri: string): void {
  try {
    if (!isUriInCacheDirectory(uri, Paths.cache.uri)) return;
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Brak dostępu albo plik już usunięty nie blokuje dalszej pracy
  }
}

/** Czyści katalog tymczasowych zdjęć przy starcie zalogowanej aplikacji i przy wylogowaniu. */
export function clearPhotosCache(): void {
  try {
    const dir = photosDirectory();
    if (dir.exists) dir.delete();
  } catch {
    // Resztki w katalogu cache posprząta system albo następny start
  }
}

export function cleanupPhoto(photo: PreparedPhoto): void {
  deleteCacheFile(photo.file.uri);
}

export function cleanupPhotos(photos: readonly PreparedPhoto[]): void {
  for (const photo of photos) cleanupPhoto(photo);
}

/**
 * Zmniejsza zdjęcie do najwyżej 2048 px na dłuższym boku i zapisuje jako JPEG (usuwa EXIF i GPS,
 * zamienia HEIC na JPEG) pod nazwą ASCII w `Paths.cache/photos`.
 * `File` z Expo nie jest `instanceof Blob`, więc `convertFormDataAsync` bierze nazwę prosto z `file.name`.
 */
async function prepareAsset(asset: ImagePicker.ImagePickerAsset, fileName: string): Promise<PreparedPhoto> {
  const initialContext = ImageManipulator.manipulate(asset.uri);
  let rendered: ImageRef | null = null;
  let secondaryContext: ReturnType<typeof ImageManipulator.manipulate> | null = null;
  let secondaryRendered: ImageRef | null = null;
  let savedUri: string | null = null;

  try {
    const requestedResize = computeResizedDimensions(asset.width, asset.height);
    if (requestedResize) initialContext.resize(requestedResize);
    rendered = await initialContext.renderAsync();

    // Na Androidzie `ImagePicker` potrafi zwrócić rozmiar 0×0, więc weryfikujemy go po zdekodowaniu
    let finalRef = rendered;
    if (!requestedResize && Math.max(rendered.width, rendered.height) > MAX_PHOTO_DIMENSION) {
      const fallbackResize = computeResizedDimensions(rendered.width, rendered.height);
      if (fallbackResize) {
        secondaryContext = ImageManipulator.manipulate(rendered);
        secondaryContext.resize(fallbackResize);
        secondaryRendered = await secondaryContext.renderAsync();
        finalRef = secondaryRendered;
      }
    }

    const saved = await finalRef.saveAsync({
      format: SaveFormat.JPEG,
      compress: PHOTO_COMPRESS_QUALITY,
    });
    savedUri = saved.uri;

    const dir = photosDirectory();
    dir.create({ idempotent: true, intermediates: true });
    const target = new File(dir, fileName);
    if (target.exists) target.delete();
    new File(saved.uri).copy(target);

    return {
      id: fileName,
      fileName,
      file: target,
      uri: target.uri,
      width: saved.width,
      height: saved.height,
    };
  } finally {
    secondaryRendered?.release();
    secondaryContext?.release();
    rendered?.release();
    initialContext.release();
    deleteCacheFile(asset.uri);
    if (savedUri) deleteCacheFile(savedUri);
  }
}

/** Prosi o aparat dopiero po stuknięciu, robi zdjęcie i przygotowuje je w `Paths.cache/photos`. */
export async function takePhoto(existingNames: ReadonlySet<string>): Promise<PickPhotosResult> {
  try {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return { kind: "camera_denied" };
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ["images"],
      exif: false,
      quality: 1,
    });
    if (result.canceled || result.assets.length === 0) return { kind: "canceled" };
    const fileName = nextPhotoFileName(new Date(), existingNames);
    const photo = await prepareAsset(result.assets[0]!, fileName);
    return { kind: "ok", photos: [photo] };
  } catch {
    return { kind: "error", message: "Nie udało się przygotować zdjęcia z aparatu." };
  }
}

/** Otwiera systemową galerię (bez pytania o zgodę) i przygotowuje do 10 zdjęć po kolei. */
export async function pickGalleryPhotos(
  existingNames: ReadonlySet<string>,
  remainingSlots: number,
): Promise<PickPhotosResult> {
  const prepared: PreparedPhoto[] = [];
  try {
    const selectionLimit = Math.max(1, Math.min(MAX_PHOTOS_PER_PICK, remainingSlots));
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      exif: false,
      allowsMultipleSelection: selectionLimit > 1,
      selectionLimit,
      quality: 1,
    });
    if (result.canceled || result.assets.length === 0) return { kind: "canceled" };

    const usedNames = new Set(existingNames);
    const assets = result.assets.slice(0, selectionLimit);
    for (const asset of assets) {
      const fileName = nextPhotoFileName(new Date(), usedNames);
      usedNames.add(fileName);
      prepared.push(await prepareAsset(asset, fileName));
    }
    return { kind: "ok", photos: prepared };
  } catch {
    cleanupPhotos(prepared);
    return { kind: "error", message: "Nie udało się przygotować wybranych zdjęć." };
  }
}

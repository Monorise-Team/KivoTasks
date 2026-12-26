import { describe, expect, it } from "vitest";
import {
  arrayBufferToDataUri,
  computeResizedDimensions,
  isUriInCacheDirectory,
  nextPhotoFileName,
} from "../src/photo-helpers";

describe("pomocniki zdjęć na telefonie", () => {
  it("tworzy nazwy plików ASCII z dopiskami przy wielu zdjęciach w tej samej sekundzie", () => {
    const moment = new Date(2026, 11, 26, 14, 32, 5);
    const used = new Set<string>();
    const first = nextPhotoFileName(moment, used);
    used.add(first);
    const second = nextPhotoFileName(moment, used);
    used.add(second);
    const third = nextPhotoFileName(moment, used);

    expect(first).toBe("zdjecie-2026-12-26-143205.jpg");
    expect(second).toBe("zdjecie-2026-12-26-143205-2.jpg");
    expect(third).toBe("zdjecie-2026-12-26-143205-3.jpg");
  });

  it("zmniejsza dłuższy bok do 2048 px i nie powiększa mniejszych zdjęć", () => {
    expect(computeResizedDimensions(4096, 3072)).toEqual({ width: 2048, height: 1536 });
    expect(computeResizedDimensions(3000, 4000)).toEqual({ width: 1536, height: 2048 });
    expect(computeResizedDimensions(3000, 3000)).toEqual({ width: 2048, height: 2048 });
    expect(computeResizedDimensions(2048, 1536)).toBeNull();
    expect(computeResizedDimensions(800, 600)).toBeNull();
    expect(computeResizedDimensions(0, 0)).toBeNull();
    expect(computeResizedDimensions(-100, 500)).toBeNull();
  });

  it("pozwala usuwać tylko pliki z katalogu podręcznego aplikacji", () => {
    expect(isUriInCacheDirectory("file:///app/cache/photos/a.jpg", "file:///app/cache/")).toBe(true);
    expect(isUriInCacheDirectory("file:///app/cache/ImagePicker/b.jpg", "file:///app/cache")).toBe(true);
    expect(isUriInCacheDirectory("file:///app/documents/a.jpg", "file:///app/cache/")).toBe(false);
    expect(isUriInCacheDirectory("file:///app/cache/../documents/a.jpg", "file:///app/cache/")).toBe(false);
    expect(isUriInCacheDirectory("file:///app/cache/", "file:///app/cache/")).toBe(false);
  });

  it("koduje bajty obrazu do adresu data: w pamięci", () => {
    const bytes = new Uint8Array([1, 2, 3, 255]);
    expect(arrayBufferToDataUri(bytes.buffer, "image/jpeg")).toBe("data:image/jpeg;base64,AQID/w==");
  });
});

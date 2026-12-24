import { baseName } from '../document/pictures';
import type { Picture } from '../document/types';
import { toBase64 } from '../io/base64';
import { pictureInfo, withoutMetadata } from '../io/pictureFile';

export interface PictureSource { name: string; data: Uint8Array }

/** Dłuższy bok obrazu, który program przerabia. Zwykłe pliki PNG i JPEG zostają w pełnej rozdzielczości. */
const LIMIT = 8192;
const SVG_SIZE = 2000;
const MAX_BYTES = 60e6;

const isSvg = (b: Uint8Array): boolean => /<svg[\s>]/i.test(new TextDecoder().decode(b.subarray(0, 4000)));

/**
 * Przygotowuje plik do wstawienia. PNG i JPEG zostają takie, jakie są, bez metadanych.
 * Pozostałe formaty, które zna przeglądarka, oraz zdjęcia obrócone przez aparat zamieniają się w PNG albo JPEG.
 */
export async function readPicture({ name: path, data }: PictureSource): Promise<Picture> {
  const name = baseName(path);
  if (data.length > MAX_BYTES) throw new Error(`Obraz „${name}” ma ponad 60 MB. Zmniejsz go i wstaw ponownie`);
  const info = pictureInfo(data);
  try {
    if (info?.plain) {
      const clean = withoutMetadata(data);
      // Uszkodzony plik ma się ujawnić teraz, a nie przy wydruku.
      (await createImageBitmap(new Blob([clean], { type: info.mime }))).close();
      return { name, mime: info.mime, data: toBase64(clean), w: info.w, h: info.h };
    }
    return { name, ...await redrawn(data, info?.mime === 'image/jpeg') };
  } catch { throw new Error(`Nie udało się odczytać obrazu „${name}”. Zapisz go jako PNG albo JPEG`); }
}

async function redrawn(data: Uint8Array, photo: boolean): Promise<Omit<Picture, 'name'>> {
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  const size = (w: number, h: number, k: number) => { canvas.width = Math.max(1, Math.round(w * k)); canvas.height = Math.max(1, Math.round(h * k)); };
  if (!photo && isSvg(data)) {
    const img = new Image();
    img.src = `data:image/svg+xml;base64,${toBase64(data)}`;
    await img.decode();
    const [w, h] = [img.naturalWidth || 300, img.naturalHeight || 150];
    size(w, h, SVG_SIZE / Math.max(w, h));
    g.drawImage(img, 0, 0, canvas.width, canvas.height);
  } else {
    const b = await createImageBitmap(new Blob([data as BlobPart]), { imageOrientation: 'from-image' });
    size(b.width, b.height, Math.min(1, LIMIT / Math.max(b.width, b.height)));
    g.drawImage(b, 0, 0, canvas.width, canvas.height);
    b.close();
  }
  const { width: w, height: h } = canvas;
  // GIF, SVG i obrazy przezroczyste idą do PNG; pełne zdjęcia do JPEG, bo PNG byłby wielokrotnie większy.
  const flat = photo || (/^(RIFF|....ftyp)/s.test(String.fromCharCode(...data.subarray(0, 8))) && isOpaque(g, w, h));
  const mime = flat ? 'image/jpeg' : 'image/png';
  const blob = await new Promise<Blob | null>((done) => { canvas.toBlob(done, mime, 0.92); });
  if (!blob) throw new Error('canvas');
  return { mime, data: toBase64(withoutMetadata(new Uint8Array(await blob.arrayBuffer()))), w, h };
}

function isOpaque(g: CanvasRenderingContext2D, w: number, h: number): boolean {
  for (let y = 0; y < h; y += 256) {
    const { data } = g.getImageData(0, y, w, Math.min(256, h - y));
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return false;
  }
  return true;
}

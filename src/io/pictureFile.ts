import type { Picture } from '../document/types';
import { fromBase64 } from './base64';

export interface PictureInfo {
  mime: Picture['mime']; w: number; h: number;
  /** 1 = gray, 3 = kolor, 4 = CMYK. */
  channels: number;
  /** Plik nadaje się do zapisania i do PDF bez przerabiania. */
  plain: boolean;
}

const PNG = [137, 80, 78, 71, 13, 10, 26, 10];
const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);
const tag = (b: Uint8Array, at: number): string => String.fromCharCode(...b.subarray(at, at + 4));

/** Rozpoznaje PNG i JPEG po zawartości, a nie po nazwie; null = inny format. */
export function pictureInfo(b: Uint8Array): PictureInfo | null {
  if (PNG.every((x, i) => b[i] === x) && b.length > 33 && tag(b, 12) === 'IHDR') {
    const d = view(b);
    const [w, h, depth, color, interlace] = [d.getUint32(16), d.getUint32(20), b[24]!, b[25]!, b[28]!];
    if (!w || !h) return null;
    // PNG z przeplotem PDF nie przyjmie, a 16 bitów na kanał tylko powiększa rysunek.
    return { mime: 'image/png', w, h, channels: color === 0 || color === 4 ? 1 : 3, plain: !interlace && depth <= 8 };
  }
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let turned = false;
  for (const s of segments(b)) {
    if (s.marker === 0xe1) turned ||= orientation(b.subarray(s.from + 4, s.to)) > 1;
    const frame = s.marker >= 0xc0 && s.marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(s.marker);
    if (!frame) continue;
    const d = view(b);
    const [h, w, channels] = [d.getUint16(s.from + 5), d.getUint16(s.from + 7), b[s.from + 9]!];
    if (!w || !h) return null;
    return { mime: 'image/jpeg', w, h, channels, plain: !turned && (channels === 1 || channels === 3) && b[s.from + 4] === 8 };
  }
  return null;
}

/** Segmenty JPEG do początku danych obrazu; from wskazuje na znacznik. */
function* segments(b: Uint8Array): Generator<{ marker: number; from: number; to: number }> {
  for (let i = 2; i + 4 <= b.length && b[i] === 0xff;) {
    const marker = b[i + 1]!;
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xda || marker === 0xd9) return;
    const to = i + 2 + view(b).getUint16(i + 2);
    if (to > b.length || to < i + 4) return;
    yield { marker, from: i, to };
    i = to;
  }
}

/** Obrót zapisany przez aparat (1 = brak). */
function orientation(b: Uint8Array): number {
  if (tag(b, 0) !== 'Exif' || b.length < 20) return 1;
  const d = view(b.subarray(6));
  const little = d.getUint16(0) === 0x4949;
  const dir = d.getUint32(4, little);
  if (dir + 2 > d.byteLength) return 1;
  for (let i = 0, n = d.getUint16(dir, little); i < n; i++) {
    const at = dir + 2 + i * 12;
    if (at + 12 > d.byteLength) return 1;
    if (d.getUint16(at, little) === 0x0112) return d.getUint16(at + 8, little);
  }
  return 1;
}

function join(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/**
 * Usuwa z pliku wszystko, co nie jest obrazem: miejsce i czas zdjęcia, nazwę aparatu, notatki, miniatury.
 * Rysunki krążą między ludźmi, a obraz zapisuje się w nich w całości.
 */
export function withoutMetadata(b: Uint8Array): Uint8Array<ArrayBuffer> {
  if (b[0] === 0xff && b[1] === 0xd8) {
    // Zostają: rozdzielczość (APP0), profil koloru (APP2) i opis kanałów Adobe (APP14).
    const drop = (m: number) => m === 0xfe || (m >= 0xe1 && m <= 0xef && m !== 0xe2 && m !== 0xee);
    const parts: Uint8Array[] = [b.subarray(0, 2)];
    let end = 2;
    for (const s of segments(b)) { if (!drop(s.marker)) parts.push(b.subarray(s.from, s.to)); end = s.to; }
    return join([...parts, b.subarray(end)]);
  }
  const keep = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'pHYs']);
  return join([b.subarray(0, 8), ...chunks(b).filter((c) => keep.has(c.name)).map((c) => b.subarray(c.from, c.to))]);
}

function chunks(b: Uint8Array): { name: string; from: number; to: number; data: Uint8Array }[] {
  const out = [];
  for (let i = 8; i + 12 <= b.length;) {
    const n = view(b).getUint32(i);
    const to = i + 12 + n;
    if (to > b.length) break;
    out.push({ name: tag(b, i + 4), from: i, to, data: b.subarray(i + 8, i + 8 + n) });
    i = to;
  }
  return out;
}

const pipe = async (b: Uint8Array, s: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(s)).arrayBuffer());
export const deflated = (b: Uint8Array) => pipe(b, new CompressionStream('deflate'));
export const inflated = (b: Uint8Array, raw = false) => pipe(b, new DecompressionStream(raw ? 'deflate-raw' : 'deflate'));

/** Piksele PNG bez przeplotu: kolor i przezroczystość osobno, po bajcie na kanał. */
export async function decodePng(b: Uint8Array): Promise<{ w: number; h: number; rgb: Uint8Array<ArrayBuffer>; alpha: Uint8Array<ArrayBuffer> }> {
  const list = chunks(b);
  const find = (name: string) => list.find((c) => c.name === name)?.data;
  const head = find('IHDR')!;
  const [w, h, depth, color] = [view(head).getUint32(0), view(head).getUint32(4), head[8]!, head[9]!];
  const [plte, trns] = [find('PLTE'), find('tRNS')];
  const channels = [1, 0, 3, 1, 2, 0, 4][color] ?? 0;
  if (!channels) throw new Error('Nieznany rodzaj PNG');
  const raw = await inflated(join(list.filter((c) => c.name === 'IDAT').map((c) => c.data)));
  const bits = channels * depth;
  const [row, step] = [Math.ceil((w * bits) / 8), Math.max(1, bits >> 3)];
  const px = new Uint8Array(row * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (row + 1)]!;
    for (let x = 0; x < row; x++) {
      const at = y * row + x;
      const a = x >= step ? px[at - step]! : 0;
      const up = y ? px[at - row]! : 0;
      const c = x >= step && y ? px[at - row - step]! : 0;
      let guess = 0;
      if (filter === 1) guess = a;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (a + up) >> 1;
      else if (filter === 4) { const p = a + up - c; const [da, du, dc] = [Math.abs(p - a), Math.abs(p - up), Math.abs(p - c)]; guess = da <= du && da <= dc ? a : du <= dc ? up : c; }
      px[at] = raw[y * (row + 1) + 1 + x]! + guess;
    }
  }
  const [rgb, alpha] = [new Uint8Array(w * h * 3), new Uint8Array(w * h).fill(255)];
  const top = depth === 16 ? 1 : 2 ** depth - 1;
  // Próbka numer i w wierszu; z 16 bitów wystarczy starszy bajt.
  const sample = (y: number, i: number): number => (depth === 8 ? px[y * row + i]! : depth === 16 ? px[y * row + i * 2]! : (px[y * row + ((i * depth) >> 3)]! >> (8 - depth - ((i * depth) & 7))) & top);
  const full = (n: number) => (depth < 8 ? Math.round((n * 255) / top) : n);
  const key = trns && (color === 0 || color === 2) ? Array.from({ length: channels }, (_, i) => (depth === 16 ? trns[i * 2]! : view(trns).getUint16(i * 2))) : null;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const s = Array.from({ length: channels }, (_, k) => sample(y, x * channels + k));
    if (color === 3) { for (let k = 0; k < 3; k++) rgb[i * 3 + k] = plte?.[s[0]! * 3 + k] ?? 0; alpha[i] = trns?.[s[0]!] ?? 255; continue; }
    const gray = color === 0 || color === 4;
    for (let k = 0; k < 3; k++) rgb[i * 3 + k] = full(s[gray ? 0 : k]!);
    if (color === 4 || color === 6) alpha[i] = s[channels - 1]!;
    else if (key?.every((v, k) => v === s[k])) alpha[i] = 0;
  }
  return { w, h, rgb, alpha };
}

/** Obraz jako strumień PDF; mask to przezroczystość. */
export interface PdfPicture { dict: string; body: Uint8Array; mask?: { dict: string; body: Uint8Array } }

export async function pdfPicture(p: Picture): Promise<PdfPicture | null> {
  if (!p.data) return null;
  const b = fromBase64(p.data);
  const info = pictureInfo(b);
  if (!info) return null;
  const head = `/Type /XObject /Subtype /Image /Width ${info.w} /Height ${info.h} /BitsPerComponent 8`;
  // JPEG wchodzi do PDF bez przepakowania, więc niczego nie traci.
  if (info.mime === 'image/jpeg') return { dict: `${head} /ColorSpace /${info.channels === 1 ? 'DeviceGray' : info.channels === 4 ? 'DeviceCMYK' : 'DeviceRGB'}${info.channels === 4 ? ' /Decode [1 0 1 0 1 0 1 0]' : ''} /Filter /DCTDecode`, body: b };
  const { rgb, alpha } = await decodePng(b);
  const gray = info.channels === 1;
  const color = gray ? rgb.filter((_, i) => i % 3 === 0) : rgb;
  const dict = `${head} /ColorSpace /${gray ? 'DeviceGray' : 'DeviceRGB'} /Filter /FlateDecode`;
  const body = await deflated(color);
  return alpha.every((a) => a === 255) ? { dict, body } : { dict, body, mask: { dict: `${head} /ColorSpace /DeviceGray /Filter /FlateDecode`, body: await deflated(alpha) } };
}

import { inflated } from './pictureFile';

export interface ZipEntry { name: string; data: Uint8Array }

function crc32(data: Uint8Array): number {
  let c = ~0;
  for (const b of data) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
  return ~c >>> 0;
}

/** Archiwum ZIP bez kompresji: DXF jest mały, a obrazy są już spakowane. */
export function zip(entries: readonly ZipEntry[]): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let at = 0;
  for (const { name, data } of entries) {
    const file = new TextEncoder().encode(name);
    const crc = crc32(data);
    // Wspólna część nagłówków: wersja, znacznik UTF-8, brak kompresji, data 1980-01-01, CRC, rozmiary, długość nazwy.
    const shared = (v: DataView, k: number) => {
      v.setUint16(k, 20, true); v.setUint16(k + 2, 0x800, true); v.setUint16(k + 8, 0x21, true);
      v.setUint32(k + 10, crc, true); v.setUint32(k + 14, data.length, true); v.setUint32(k + 18, data.length, true); v.setUint16(k + 22, file.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); shared(local, 4);
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true); entry.setUint16(4, 20, true); shared(entry, 6); entry.setUint32(42, at, true);
    parts.push(new Uint8Array(local.buffer), file, data);
    central.push(new Uint8Array(entry.buffer), file);
    at += 30 + file.length + data.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
  end.setUint32(12, central.reduce((n, p) => n + p.length, 0), true); end.setUint32(16, at, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let k = 0;
  for (const p of all) { out.set(p, k); k += p.length; }
  return out;
}

const LIMIT = 500e6;

/** Pliki z archiwum, bez folderów i śmieci systemowych. */
export async function unzip(b: Uint8Array): Promise<ZipEntry[]> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = b.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('To nie jest poprawne archiwum ZIP');
  const out: ZipEntry[] = [];
  let total = 0;
  let at = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0 && at + 46 <= b.length && v.getUint32(at, true) === 0x02014b50; i--) {
    const [method, packed, size, n, extra, note, local] = [v.getUint16(at + 10, true), v.getUint32(at + 20, true), v.getUint32(at + 24, true), v.getUint16(at + 28, true), v.getUint16(at + 30, true), v.getUint16(at + 32, true), v.getUint32(at + 42, true)];
    const name = new TextDecoder().decode(b.subarray(at + 46, at + 46 + n));
    at += 46 + n + extra + note;
    if (name.endsWith('/') || name.startsWith('__MACOSX/') || local + 30 > b.length) continue;
    // Małe archiwum potrafi rozwinąć się do gigabajtów i zatrzymać przeglądarkę.
    total += size;
    if (total > LIMIT) throw new Error('Archiwum jest za duże');
    const from = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = b.subarray(from, from + packed);
    if (method === 0) out.push({ name, data });
    else if (method === 8) out.push({ name, data: await inflated(data, true) });
    else throw new Error('Archiwum używa nieobsługiwanej kompresji');
  }
  return out;
}

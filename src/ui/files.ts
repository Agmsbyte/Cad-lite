import { EXTENSION } from '../io/native';

/** Zapis pliku: przez hosta artefaktu, gdy strona działa w Claude, w przeciwnym razie zwykłe pobieranie. */
interface Downloads { save(o: { filename: string; data: string | Blob }): Promise<unknown> }
interface ClaudeHost { use(name: string): Promise<unknown> }

const host = (globalThis as { claude?: ClaudeHost }).claude;
const downloads: Promise<Downloads | null> = host?.use ? host.use('downloads').then((d) => d as Downloads | null, () => null) : Promise.resolve(null);

const REASONS: Record<string, string> = {
  declined: 'Zapis anulowany',
  rate_limited: 'Poczekaj chwilę i zapisz ponownie',
  host_unavailable: 'Ta aplikacja nie zapisuje plików. Otwórz stronę w przeglądarce',
};

/** Zwraca komunikat dla użytkownika. */
export async function saveFile(name: string, data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  if (host?.use) {
    const d = await downloads;
    if (!d) return 'Zapis plików jest niedostępny w tym widoku';
    // Host przyjmuje tylko znane rozszerzenia, więc DXF idzie w archiwum ZIP, a rysunek jako JSON.
    const out = /\.(dxf|step|stl)$/.test(name) ? { filename: name.replace(/\.\w+$/, '.zip'), data: new Blob([zip(name, bytes) as BlobPart]) }
      : { filename: name.endsWith(EXTENSION) ? `${name}.json` : name, data: new Blob([bytes as BlobPart]) };
    try { await d.save(out); return `Zapisano ${out.filename}`; } catch (e) {
      return REASONS[(e as { code?: string }).code ?? ''] ?? 'Nie udało się zapisać pliku';
    }
  }
  const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return `Zapisano ${name}`;
}

function crc32(data: Uint8Array): number {
  let c = ~0;
  for (const b of data) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
  return ~c >>> 0;
}

/** Archiwum ZIP z jednym nieskompresowanym plikiem. */
export function zip(name: string, data: Uint8Array): Uint8Array {
  const file = new TextEncoder().encode(name);
  const crc = crc32(data);
  // Wspólna część nagłówków: wersja, znacznik UTF-8, brak kompresji, data 1980-01-01, CRC, rozmiary, długość nazwy.
  const shared = (v: DataView, at: number) => {
    v.setUint16(at, 20, true); v.setUint16(at + 2, 0x800, true); v.setUint16(at + 8, 0x21, true);
    v.setUint32(at + 10, crc, true); v.setUint32(at + 14, data.length, true); v.setUint32(at + 18, data.length, true); v.setUint16(at + 22, file.length, true);
  };
  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true); shared(local, 4);
  const central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true); central.setUint16(4, 20, true); shared(central, 6);
  const end = new DataView(new ArrayBuffer(22));
  const start = 30 + file.length + data.length;
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, 1, true); end.setUint16(10, 1, true);
  end.setUint32(12, 46 + file.length, true); end.setUint32(16, start, true);
  const parts = [new Uint8Array(local.buffer), file, data, new Uint8Array(central.buffer), file, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

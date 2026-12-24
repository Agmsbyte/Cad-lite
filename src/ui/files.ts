import { EXTENSION } from '../io/native';
import { zip } from '../io/zip';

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
    const out = /\.(dxf|step|stl)$/.test(name) ? { filename: name.replace(/\.\w+$/, '.zip'), data: new Blob([zip([{ name, data: bytes }])]) }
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

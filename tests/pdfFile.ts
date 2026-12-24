export interface PdfSource {
  content: string; media?: number[]; crop?: number[]; rotate?: number; userUnit?: number;
  /** Wpisy słownika Resources, np. „/XObject << /F 10 0 R >>”; obiekty dodatkowe mają numery od 10. */
  resources?: string; objects?: string[]; catalog?: string; pages?: string[]; annots?: string;
}

const stream = (dict: string, body: string): string => `<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream`;
export const form = (body: string, dict = '/BBox [0 0 1000 1000]'): string => stream(`/Type /XObject /Subtype /Form ${dict}`, body);
export const raw = stream;

/** Najmniejszy poprawny PDF z podaną treścią strony. Czcionki F1 i F2 to Helvetica i Courier bez osadzania. */
export function makePdf(s: PdfSource): Uint8Array {
  const { media = [0, 0, 720, 720], objects = [] } = s;
  const all = new Map<number, string>();
  const contents = s.pages ?? [s.content];
  const first = 100;
  all.set(1, `<< /Type /Catalog /Pages 2 0 R ${s.catalog ?? ''} >>`);
  all.set(2, `<< /Type /Pages /Kids [${contents.map((_, i) => `${first + i * 2} 0 R`).join(' ')}] /Count ${contents.length} >>`);
  all.set(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  all.set(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>');
  objects.forEach((o, i) => all.set(10 + i, o));
  contents.forEach((c, i) => {
    all.set(first + i * 2, `<< /Type /Page /Parent 2 0 R /MediaBox [${media.join(' ')}]${s.crop ? ` /CropBox [${s.crop.join(' ')}]` : ''}${s.rotate ? ` /Rotate ${s.rotate}` : ''}${s.userUnit ? ` /UserUnit ${s.userUnit}` : ''}${s.annots ? ` /Annots [${s.annots}]` : ''} /Contents ${first + i * 2 + 1} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> ${s.resources ?? ''} >> >>`);
    all.set(first + i * 2 + 1, stream('', c));
  });
  let out = '%PDF-1.7\n';
  const at = new Map<number, number>();
  for (const [n, body] of all) { at.set(n, out.length); out += `${n} 0 obj\n${body}\nendobj\n`; }
  const xref = out.length;
  const size = Math.max(...all.keys()) + 1;
  out += `xref\n0 ${size}\n`;
  for (let n = 0; n < size; n++) out += at.has(n) ? `${String(at.get(n)).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n';
  out += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (c) => c.charCodeAt(0));
}

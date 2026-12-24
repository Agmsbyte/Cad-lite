import type { HAlign, VAlign } from './types';
import { type Vec, v } from '../geometry/vec';
import { GLYPHS } from './fontData';

/** Litera jako łamane; współrzędne w jednostkach, gdzie wysokość wielkiej litery = 1. */
export interface Glyph { width: number; strokes: Vec[][] }

const CAP = 21;
const cache = new Map<string, Glyph>();

/** Znaki, których nie ma w danych Hersheya, budujemy z litery i znaku diakrytycznego. */
const MARKS: Record<string, string> = {
  acute: '-1 2 3 6', grave: '1 2 -3 6', dot: '0 3 -1 4 0 5 1 4 0 3',
  diaeresis: '-4 3 -5 4 -4 5 -3 4 -4 3|4 3 3 4 4 5 5 4 4 3', circumflex: '-4 2 0 6 4 2', caron: '-4 6 0 2 4 6',
  ring: '0 1 -2 2 -2 4 0 5 2 4 2 2 0 1', tilde: '-5 3 -3 5 -1 5 1 3 3 3 5 5',
};
const COMPOSED: Record<string, [string, string]> = {
  ć: ['c', 'acute'], ń: ['n', 'acute'], ó: ['o', 'acute'], ś: ['s', 'acute'], ź: ['z', 'acute'], ż: ['z', 'dot'],
  Ć: ['C', 'acute'], Ń: ['N', 'acute'], Ó: ['O', 'acute'], Ś: ['S', 'acute'], Ź: ['Z', 'acute'], Ż: ['Z', 'dot'],
  ä: ['a', 'diaeresis'], ö: ['o', 'diaeresis'], ü: ['u', 'diaeresis'], Ä: ['A', 'diaeresis'], Ö: ['O', 'diaeresis'], Ü: ['U', 'diaeresis'],
  é: ['e', 'acute'], á: ['a', 'acute'], ú: ['u', 'acute'], ý: ['y', 'acute'], É: ['E', 'acute'], Á: ['A', 'acute'], Ú: ['U', 'acute'],
  è: ['e', 'grave'], à: ['a', 'grave'], ê: ['e', 'circumflex'], â: ['a', 'circumflex'], ô: ['o', 'circumflex'],
  č: ['c', 'caron'], š: ['s', 'caron'], ž: ['z', 'caron'], ř: ['r', 'caron'], ě: ['e', 'caron'],
  Č: ['C', 'caron'], Š: ['S', 'caron'], Ž: ['Z', 'caron'], Ř: ['R', 'caron'], å: ['a', 'ring'], ů: ['u', 'ring'], ñ: ['n', 'tilde'],
};
/** Znaki rysowane wprost; zapis jak w fontData. */
const EXTRA: Record<string, string> = {
  // Przecinek Hersheya zlewa się z kropką przy małym piśmie, więc ma dłuższy ogonek.
  ',': '10|5 2 4 1 5 0 6 1 5 2|6 1 6 -2 3 -6',
  '°': '12|6 21 4 20 3 18 4 16 6 15 8 16 9 18 8 20 6 21',
  'Ø': '22|9 21 7 20 5 18 4 16 3 13 3 8 4 5 5 3 7 1 9 0 13 0 15 1 17 3 18 5 19 8 19 13 18 16 17 18 15 20 13 21 9 21|2 -2 20 23',
  '±': '26|13 18 13 4|4 11 22 11|4 0 22 0', '×': '22|5 16 17 4|17 16 5 4', '·': '10|5 9 4 8 5 7 6 8 5 9',
  '–': '20|3 9 17 9', '—': '28|2 9 26 9', '≤': '24|20 18 4 11 20 4|4 0 20 0', '≥': '24|4 18 20 11 4 4|4 0 20 0',
};

function parse(data: string): Glyph {
  const [w, ...rest] = data.split('|');
  return { width: Number(w) / CAP, strokes: rest.map(points) };
}

function points(s: string): Vec[] {
  const n = s.split(' ').map(Number);
  const out: Vec[] = [];
  for (let i = 0; i + 1 < n.length; i += 2) out.push(v(n[i]! / CAP, n[i + 1]! / CAP));
  return out;
}

const shift = (strokes: Vec[][], dx: number, dy: number): Vec[][] => strokes.map((s) => s.map((p) => v(p.x + dx, p.y + dy)));

function build(ch: string): Glyph {
  const raw = EXTRA[ch] ?? GLYPHS[ch];
  if (raw) return parse(raw);
  if (ch === '⌀' || ch === 'ø') return glyph('Ø');
  if (ch === '\u00a0' || ch === '\t') return glyph(' ');
  if (ch === '²' || ch === '³') {
    const g = glyph(ch === '²' ? '2' : '3');
    return { width: g.width * 0.6, strokes: g.strokes.map((s) => s.map((p) => v(p.x * 0.55, p.y * 0.55 + 0.5))) };
  }
  if (ch === '„' || ch === '”' || ch === '“') {
    const g = glyph('"');
    return ch === '„' ? { width: g.width, strokes: shift(g.strokes, 0, -0.85) } : g;
  }
  if (ch === '’' || ch === '‘') return glyph("'");
  if ('ąęĄĘ'.includes(ch)) {
    const g = glyph(ch.normalize('NFD')[0]!);
    const right = ch === 'ą' || ch === 'Ą' ? Math.max(...g.strokes.flat().map((p) => p.x)) : 12 / CAP;
    return { width: g.width, strokes: [...g.strokes, points('0 0 -2 -2 -2 -4 0 -5 2 -4').map((p) => v(p.x + right, p.y))] };
  }
  if (ch === 'ł' || ch === 'Ł') {
    const g = glyph(ch === 'ł' ? 'l' : 'L');
    const x = g.strokes[0]![0]!.x;
    return { width: g.width, strokes: [...g.strokes, ch === 'ł' ? [v(x - 0.14, 0.42), v(x + 0.14, 0.62)] : [v(x - 0.17, 0.36), v(x + 0.3, 0.62)]] };
  }
  const c = COMPOSED[ch];
  if (c) {
    const g = glyph(c[0]);
    const xs = g.strokes.flat();
    const cx = (Math.min(...xs.map((p) => p.x)) + Math.max(...xs.map((p) => p.x))) / 2;
    const top = Math.max(...xs.map((p) => p.y));
    return { width: g.width, strokes: [...g.strokes, ...MARKS[c[1]]!.split('|').map((m) => points(m).map((p) => v(p.x + cx, p.y + top)))] };
  }
  const plain = ch.normalize('NFD')[0]!;
  if (plain !== ch && GLYPHS[plain]) return glyph(plain);
  // Nieznany znak widać jako ramkę, zamiast żeby cicho znikał.
  return (unknown ??= parse('16|3 0 3 21 13 21 13 0 3 0'));
}
let unknown: Glyph | undefined;
export const hasGlyph = (ch: string): boolean => { const g = glyph(ch); return g !== unknown; };

export function glyph(ch: string): Glyph {
  let g = cache.get(ch);
  if (!g) cache.set(ch, (g = build(ch)));
  return g;
}

export const LINE_SPACING = 1.6;

export const textWidth = (line: string): number => {
  let w = 0;
  for (const ch of line) w += glyph(ch).width;
  return w;
};

export interface TextGeom { p: Vec; text: string; h: number; rot: number; ha: HAlign; va: VAlign; width?: number }

function layout(t: TextGeom): { lines: string[]; widths: number[]; top: number } {
  const lines = t.text.split('\n');
  const extra = (lines.length - 1) * LINE_SPACING;
  // Przesunięcie linii bazowej pierwszego wiersza względem punktu wstawienia.
  const top = t.va === 'base' ? 0 : t.va === 'top' ? -1 : (extra - 1) / 2;
  return { lines, widths: lines.map((l) => textWidth(l) * (t.width ?? 1)), top };
}

const alignX = (ha: HAlign, w: number): number => (ha === 'left' ? 0 : ha === 'center' ? -w / 2 : -w);

/** Tekst jako łamane w układzie rysunku. */
export function textStrokes(t: TextGeom): Vec[][] {
  const { lines, widths, top } = layout(t);
  const c = Math.cos(t.rot) * t.h;
  const s = Math.sin(t.rot) * t.h;
  const k = t.width ?? 1;
  const out: Vec[][] = [];
  lines.forEach((line, i) => {
    let x = alignX(t.ha, widths[i]!);
    const y = top - i * LINE_SPACING;
    for (const ch of line) {
      const g = glyph(ch);
      for (const st of g.strokes) out.push(st.map((p) => v(t.p.x + (p.x * k + x) * c - (p.y + y) * s, t.p.y + (p.x * k + x) * s + (p.y + y) * c)));
      x += g.width * k;
    }
  });
  return out;
}

/** Narożniki prostokąta otaczającego tekst. */
export function textBox(t: TextGeom): [Vec, Vec, Vec, Vec] {
  const { lines, widths, top } = layout(t);
  const w = Math.max(...widths, 0.2);
  const x0 = alignX(t.ha, w);
  const y1 = top + 1;
  const y0 = top - (lines.length - 1) * LINE_SPACING;
  const c = Math.cos(t.rot) * t.h;
  const s = Math.sin(t.rot) * t.h;
  const at = (x: number, y: number) => v(t.p.x + x * c - y * s, t.p.y + x * s + y * c);
  return [at(x0, y0), at(x0 + w, y0), at(x0 + w, y1), at(x0, y1)];
}

/** Zawija akapity do szerokości width (w jednostkach rysunku); słowa dłuższe od wiersza zostają całe. */
export function wrapText(text: string, width: number, h: number, factor: number): string {
  if (!(width > 0)) return text;
  const max = (width / (h * factor)) * 1.001;
  return text.split('\n').flatMap((paragraph) => {
    const out: string[] = [];
    let row = '';
    for (const word of paragraph.split(' ')) {
      const next = row ? `${row} ${word}` : word;
      if (row && textWidth(next) > max) { out.push(row); row = word; } else row = next;
    }
    out.push(row);
    return out;
  }).join('\n');
}

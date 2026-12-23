import type { Drawing } from '../document/document';
import { clipSegment } from '../geometry/clip';
import { type Vec, v } from '../geometry/vec';
import { textStrokes, textWidth } from '../document/strokeFont';
import { type HAlign, UNIT_MM } from '../document/types';
import { type Sink, display } from '../render/display';

export const PAPERS: Record<string, [number, number]> = {
  A4: [210, 297], A3: [297, 420], A2: [420, 594], A1: [594, 841], A0: [841, 1189],
};
export const SCALES = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000];

export interface PlotOptions {
  paper: string; landscape: boolean;
  /** Mianownik skali: 50 = 1:50; 0.5 = 2:1. */
  scale: number;
  /** Środek wydruku w jednostkach rysunku. */
  center: Vec;
  mono: boolean; frame: boolean;
  title: string; author: string; date: string;
}

/** Strona w milimetrach, początek w lewym dolnym rogu. Tę samą stronę pokazuje podgląd i zapisuje PDF. */
export interface Page {
  width: number; height: number;
  lines: { x1: number; y1: number; x2: number; y2: number; color: string; weight: number }[];
  /** Wielokąty jednego wypełnienia trafiają do jednej ścieżki, żeby między nimi nie było szwów. */
  fills: { polys: number[][]; color: string }[];
}

/** Obszar rysunku na kartce: margines 20 mm z lewej na wpięcie, 10 mm z pozostałych stron. */
export function plotArea(o: Pick<PlotOptions, 'paper' | 'landscape' | 'frame'>): { x: number; y: number; w: number; h: number; W: number; H: number } {
  const [a, b] = PAPERS[o.paper] ?? PAPERS['A4']!;
  const [W, H] = o.landscape ? [b, a] : [a, b];
  return o.frame ? { x: 20, y: 10, w: W - 30, h: H - 20, W, H } : { x: 5, y: 5, w: W - 10, h: H - 10, W, H };
}

const TITLE_H = 24;

/** Najmniejszy znormalizowany mianownik, przy którym rysunek mieści się na kartce. */
export function fitScale(doc: Drawing, o: Pick<PlotOptions, 'paper' | 'landscape' | 'frame'>): number {
  const b = doc.extents();
  if (!b) return 1;
  const a = plotArea(o);
  const mm = UNIT_MM[doc.settings.units];
  const h = a.h - (o.frame ? TITLE_H : 0);
  const need = Math.max(((b.maxX - b.minX) * mm) / a.w, ((b.maxY - b.minY) * mm) / h);
  return SCALES.find((s) => s >= need * 0.9999) ?? Math.ceil(need / 1000) * 1000;
}

export const scaleLabel = (s: number): string => (s >= 1 ? `1:${s}` : `${Number((1 / s).toPrecision(6))}:1`);

export function layoutPage(doc: Drawing, o: PlotOptions): Page {
  const a = plotArea(o);
  const page: Page = { width: a.W, height: a.H, lines: [], fills: [] };
  const k = UNIT_MM[doc.settings.units] / o.scale;
  const h = a.h - (o.frame ? TITLE_H : 0);
  const ox = a.x + a.w / 2 - o.center.x * k;
  const oy = a.y + (o.frame ? TITLE_H : 0) + h / 2 - o.center.y * k;
  const clip = { minX: a.x, minY: a.y + (o.frame ? TITLE_H : 0), maxX: a.x + a.w, maxY: a.y + a.h };
  const ink = (c: string): string => (c === 'fg' || o.mono ? '#000000' : c);
  const sink: Sink = {
    line(ax, ay, bx, by, s) {
      if (!s.print) return;
      const c = clipSegment(ax * k + ox, ay * k + oy, bx * k + ox, by * k + oy, clip);
      if (c) page.lines.push({ x1: c[0], y1: c[1], x2: c[2], y2: c[3], color: ink(s.color), weight: s.weight });
    },
    fill(coords, indices, s) {
      if (!s.print) return;
      const polys: number[][] = [];
      for (let i = 0; i < indices.length; i += 3) {
        const tri: number[] = [];
        for (let j = 0; j < 3; j++) { const n = indices[i + j]! * 2; tri.push(coords[n]! * k + ox, coords[n + 1]! * k + oy); }
        const pts = clipPolygon(tri, clip);
        if (pts.length >= 6) polys.push(pts);
      }
      if (polys.length) page.fills.push({ polys, color: ink(s.color) });
    },
  };
  // Łuki odbiegają od ideału o najwyżej 0,014 mm na papierze, czyli mniej niż widać na wydruku.
  const px = 0.2 / k;
  const box = { minX: (clip.minX - ox) / k, minY: (clip.minY - oy) / k, maxX: (clip.maxX - ox) / k, maxY: (clip.maxY - oy) / k };
  for (const e of doc.search(box)) display(e, doc, { px, exact: true }, sink);
  if (o.frame) drawFrame(page, a, o);
  return page;
}

function drawFrame(page: Page, a: ReturnType<typeof plotArea>, o: PlotOptions): void {
  const black = '#000000';
  const line = (x1: number, y1: number, x2: number, y2: number, weight: number) => page.lines.push({ x1, y1, x2, y2, color: black, weight });
  const rect = (x: number, y: number, w: number, h: number, t: number) => { line(x, y, x + w, y, t); line(x + w, y, x + w, y + h, t); line(x + w, y + h, x, y + h, t); line(x, y + h, x, y, t); };
  const text = (s: string, x: number, y: number, h: number, max: number, ha: HAlign = 'left') => {
    // Za długi tekst zwęża się do szerokości pola.
    const size = Math.min(h, max / Math.max(textWidth(s), 0.01));
    for (const st of textStrokes({ p: v(x, y), text: s, h: size, rot: 0, ha, va: 'base' }))
      for (let i = 1; i < st.length; i++) line(st[i - 1]!.x, st[i - 1]!.y, st[i]!.x, st[i]!.y, h > 3 ? 0.35 : 0.18);
  };
  rect(a.x, a.y, a.w, a.h, 0.7);
  const w = Math.min(180, a.w);
  const x = a.x + a.w - w;
  const y = a.y;
  rect(x, y, w, TITLE_H, 0.5);
  const cols = [x + w * 0.52, x + w * 0.78];
  line(cols[0]!, y, cols[0]!, y + TITLE_H, 0.25);
  line(cols[1]!, y, cols[1]!, y + TITLE_H, 0.25);
  line(cols[0]!, y + TITLE_H / 2, x + w, y + TITLE_H / 2, 0.25);
  const cell = (label: string, value: string, cx: number, cy: number, max: number, h: number) => { text(label, cx + 2, cy + 8, 1.8, max - 4); text(value, cx + 2, cy + 2.5, h, max - 4); };
  text('Tytuł', x + 2, y + TITLE_H - 4, 1.8, w * 0.5);
  text(o.title || ' ', x + 2, y + 8, 5, w * 0.52 - 4);
  cell('Autor', o.author || ' ', cols[0]!, y + TITLE_H / 2, w * 0.26, 3.5);
  cell('Data', o.date, cols[0]!, y, w * 0.26, 3.5);
  cell('Skala', scaleLabel(o.scale), cols[1]!, y + TITLE_H / 2, w * 0.22, 3.5);
  cell('Format', o.paper, cols[1]!, y, w * 0.22, 3.5);
}

/** Sutherland–Hodgman: przycięcie wielokąta do prostokąta. */
export function clipPolygon(pts: number[], b: { minX: number; minY: number; maxX: number; maxY: number }): number[] {
  const sides: [number, number, number][] = [[0, 1, b.minX], [0, -1, -b.maxX], [1, 1, b.minY], [1, -1, -b.maxY]];
  let poly = pts;
  for (const [axis, sign, limit] of sides) {
    const out: number[] = [];
    for (let i = 0; i < poly.length; i += 2) {
      const j = (i + poly.length - 2) % poly.length;
      const [p, q] = [[poly[j]!, poly[j + 1]!], [poly[i]!, poly[i + 1]!]] as const;
      const dp = p[axis]! * sign - limit;
      const dq = q[axis]! * sign - limit;
      if (dp >= 0 !== dq >= 0) { const t = dp / (dp - dq); out.push(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t); }
      if (dq >= 0) out.push(q[0], q[1]);
    }
    poly = out;
    if (!poly.length) break;
  }
  return poly;
}

const PT = 72 / 25.4;
const f = (n: number): string => { const s = (n * PT).toFixed(3); return s.includes('.') ? s.replace(/\.?0+$/, '') : s; };
const paint = (c: string): string => [1, 3, 5].map((i) => (Number.parseInt(c.slice(i, i + 2), 16) / 255).toFixed(3).replace(/\.?0+$/, '')).join(' ');

/** Wektorowy PDF 1.4. Milimetr na stronie jest milimetrem na papierze. */
export async function writePdf(page: Page, title: string): Promise<Uint8Array> {
  const ops: string[] = ['1 J 1 j'];
  let color = '';
  for (const t of page.fills) {
    if (t.color !== color) ops.push(`${paint((color = t.color))} rg`);
    for (const p of t.polys) {
      ops.push(`${f(p[0]!)} ${f(p[1]!)} m`);
      for (let i = 2; i < p.length; i += 2) ops.push(`${f(p[i]!)} ${f(p[i + 1]!)} l`);
      ops.push('h');
    }
    ops.push('f');
  }
  const groups = new Map<string, Page['lines']>();
  for (const l of page.lines) { const key = `${l.color} ${l.weight}`; const g = groups.get(key); if (g) g.push(l); else groups.set(key, [l]); }
  for (const list of groups.values()) {
    ops.push(`${paint(list[0]!.color)} RG ${f(Math.max(list[0]!.weight, 0.05))} w`);
    let [x, y] = [Number.NaN, Number.NaN];
    let run = 0;
    for (const l of list) {
      // Stykające się odcinki tworzą jedną ścieżkę, więc narożniki są ciągłe.
      if (l.x1 !== x || l.y1 !== y) { if (run > 2000) { ops.push('S'); run = 0; } ops.push(`${f(l.x1)} ${f(l.y1)} m`); }
      ops.push(`${f(l.x2)} ${f(l.y2)} l`);
      [x, y] = [l.x2, l.y2];
      run++;
    }
    ops.push('S');
  }
  const raw = new TextEncoder().encode(ops.join('\n'));
  const body = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());

  const utf16 = `<FEFF${[...title].flatMap((c) => c.split('')).map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('')}>`;
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const offsets: number[] = [];
  const put = (d: string | Uint8Array) => { const b = typeof d === 'string' ? enc.encode(d) : d; chunks.push(b); size += b.length; };
  const obj = (s: string) => { offsets.push(size); put(`${offsets.length} 0 obj\n${s}\nendobj\n`); };
  put('%PDF-1.4\n');
  put(new Uint8Array([37, 200, 201, 202, 203, 10]));
  obj('<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>');
  obj('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(page.width)} ${f(page.height)}] /Contents 4 0 R /Resources << >> >>`);
  offsets.push(size);
  put(`4 0 obj\n<< /Length ${body.length} /Filter /FlateDecode >>\nstream\n`); put(body); put('\nendstream\nendobj\n');
  obj(`<< /Title ${utf16} /Producer (Cad-lite) >>`);
  const xref = size;
  put(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  put(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

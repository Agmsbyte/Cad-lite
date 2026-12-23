import type { Drawing } from '../document/document';
import { PAPERS, fitModel, frameDrafts, layoutFrame, paperArea, scaleLabel, viewportContext, viewportFactor, viewportRect, viewportsOf } from '../document/layout';
import { type Draft, type Entity, type Layout, MODEL, UNIT_MM } from '../document/types';
import type { BBox } from '../geometry/bbox';
import { clipSegment } from '../geometry/clip';
import type { Vec } from '../geometry/vec';
import { type DisplayContext, type Sink, display } from '../render/display';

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

const sizeOf = (o: Pick<PlotOptions, 'paper' | 'landscape'>): [number, number] => {
  const [a, b] = PAPERS[o.paper] ?? PAPERS['A4']!;
  return o.landscape ? [b, a] : [a, b];
};

/** Skala, przy której cały model mieści się na kartce. */
export const fitScale = (doc: Drawing, o: Pick<PlotOptions, 'paper' | 'landscape' | 'frame'>): number => fitModel(doc, paperArea(...sizeOf(o), o.frame)).scale;

/** Rysuje obiekty na stronie: m przelicza ich układ na milimetry papieru, clip ogranicza widoczny fragment. */
function paint(page: Page, entities: Iterable<Entity>, ctx: DisplayContext, m: { k: number; x: number; y: number }, clip: BBox, mono: boolean): void {
  const ink = (c: string): string => (c === 'fg' || mono ? '#000000' : c);
  const sink: Sink = {
    line(ax, ay, bx, by, s) {
      if (!s.print) return;
      const c = clipSegment(ax * m.k + m.x, ay * m.k + m.y, bx * m.k + m.x, by * m.k + m.y, clip);
      if (c) page.lines.push({ x1: c[0], y1: c[1], x2: c[2], y2: c[3], color: ink(s.color), weight: s.weight });
    },
    fill(coords, indices, s) {
      if (!s.print) return;
      const polys: number[][] = [];
      for (let i = 0; i < indices.length; i += 3) {
        const tri: number[] = [];
        for (let j = 0; j < 3; j++) { const n = indices[i + j]! * 2; tri.push(coords[n]! * m.k + m.x, coords[n + 1]! * m.k + m.y); }
        const pts = clipPolygon(tri, clip);
        if (pts.length >= 6) polys.push(pts);
      }
      if (polys.length) page.fills.push({ polys, color: ink(s.color) });
    },
  };
  // Łuki odbiegają od ideału o najwyżej 0,014 mm na papierze, czyli mniej niż widać na wydruku.
  const px = 0.2 / m.k;
  for (const e of entities) display(e, ctx, { px, exact: true }, sink);
}

const asEntities = (list: readonly Draft[]): Entity[] => list.map((d, i) => ({ layer: '', color: null, linetype: null, weight: null, ...d, id: -1 - i }) as Entity);

/** Szybki wydruk modelu w jednej skali, bez zakładania arkusza. */
export function layoutPage(doc: Drawing, o: PlotOptions): Page {
  const [width, height] = sizeOf(o);
  const page: Page = { width, height, lines: [], fills: [] };
  const a = paperArea(width, height, o.frame);
  const k = UNIT_MM[doc.modelSettings.units] / o.scale;
  const m = { k, x: a.x + a.w / 2 - o.center.x * k, y: a.y + a.h / 2 - o.center.y * k };
  const clip = { minX: a.x, minY: a.y, maxX: a.x + a.w, maxY: a.y + a.h };
  const seen = { minX: (clip.minX - m.x) / k, minY: (clip.minY - m.y) / k, maxX: (clip.maxX - m.x) / k, maxY: (clip.maxY - m.y) / k };
  paint(page, doc.search(seen, MODEL), doc.contextOf(MODEL), m, clip, o.mono);
  if (o.frame) paint(page, asEntities(frameDrafts(width, height, { title: o.title, note: '', author: o.author, date: o.date, scale: scaleLabel(o.scale), format: o.paper })), doc.contextOf(MODEL), PAPER, whole(page), o.mono);
  return page;
}

const PAPER = { k: 1, x: 0, y: 0 };
const whole = (p: Page): BBox => ({ minX: 0, minY: 0, maxX: p.width, maxY: p.height });

/** Arkusz: rzuty, potem to, co narysowano na papierze, i ramka. */
export function sheetPage(doc: Drawing, layout: Layout, mono = false): Page {
  const page: Page = { width: layout.width, height: layout.height, lines: [], fills: [] };
  const model = doc.modelSettings;
  for (const vp of viewportsOf(doc, layout.id)) {
    const k = viewportFactor(vp, model);
    const r = viewportRect(vp);
    const clip = { minX: Math.max(r.minX, 0), minY: Math.max(r.minY, 0), maxX: Math.min(r.maxX, page.width), maxY: Math.min(r.maxY, page.height) };
    if (clip.minX >= clip.maxX || clip.minY >= clip.maxY) continue;
    const m = { k, x: vp.p.x - vp.center.x * k, y: vp.p.y - vp.center.y * k };
    const seen = { minX: (r.minX - m.x) / k, minY: (r.minY - m.y) / k, maxX: (r.maxX - m.x) / k, maxY: (r.maxY - m.y) / k };
    paint(page, doc.search(seen, MODEL), viewportContext(doc, vp), m, clip, mono);
  }
  const own = [...doc.entitiesOf(layout.id).values()].sort((a, b) => a.id - b.id);
  paint(page, [...own, ...asEntities(layoutFrame(doc, layout))], doc.contextOf(layout.id), PAPER, whole(page), mono);
  return page;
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
const rgbOf = (c: string): string => [1, 3, 5].map((i) => (Number.parseInt(c.slice(i, i + 2), 16) / 255).toFixed(3).replace(/\.?0+$/, '')).join(' ');

/** Treść strony jako operatory PDF. */
function content(page: Page): string {
  const ops: string[] = ['1 J 1 j'];
  let color = '';
  for (const t of page.fills) {
    if (t.color !== color) ops.push(`${rgbOf(color = t.color)} rg`);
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
    ops.push(`${rgbOf(list[0]!.color)} RG ${f(Math.max(list[0]!.weight, 0.05))} w`);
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
  return ops.join('\n');
}

const deflate = async (s: string): Promise<Uint8Array> =>
  new Uint8Array(await new Response(new Blob([new TextEncoder().encode(s)]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());

/** Wektorowy PDF 1.4, jedna strona na arkusz. Milimetr na stronie jest milimetrem na papierze. */
export async function writePdf(pages: readonly Page[], title: string): Promise<Uint8Array> {
  const utf16 = `<FEFF${title.split('').map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('')}>`;
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const offsets: number[] = [];
  const put = (d: string | Uint8Array) => { const b = typeof d === 'string' ? enc.encode(d) : d; chunks.push(b); size += b.length; };
  const obj = (s: string) => { offsets.push(size); put(`${offsets.length} 0 obj\n${s}\nendobj\n`); };
  put('%PDF-1.4\n');
  put(new Uint8Array([37, 200, 201, 202, 203, 10]));
  // Obiekty: 1 katalog, 2 drzewo stron, 3 opis, dalej pary strona + treść.
  obj('<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None >> >>');
  obj(`<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  obj(`<< /Title ${utf16} /Producer (Cad-lite) >>`);
  for (const page of pages) {
    const body = await deflate(content(page));
    const id = offsets.length + 1;
    obj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(page.width)} ${f(page.height)}] /Contents ${id + 1} 0 R /Resources << >> >>`);
    offsets.push(size);
    put(`${id + 1} 0 obj\n<< /Length ${body.length} /Filter /FlateDecode >>\nstream\n`); put(body); put('\nendstream\nendobj\n');
  }
  const xref = size;
  put(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  put(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

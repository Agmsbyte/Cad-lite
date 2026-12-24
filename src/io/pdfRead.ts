import type { Color, Draft } from '../document/types';
import { hasGlyph, textWidth } from '../document/strokeFont';
import { type BBox, boxOf, emptyBox, isEmpty } from '../geometry/bbox';
import { commonCircle, cubicToArcs } from '../geometry/bezier';
import { clipSegment, insideLoops } from '../geometry/clip';
import { type PVertex, distanceTo, flattenPath, seg } from '../geometry/curves';
import { type Mat, apply, applyDir, compose, det, inverse, scaleOf, translation } from '../geometry/mat';
import { type Vec, add, angleOf, cross, dist, dot, lerp, mul, norm, sub, v } from '../geometry/vec';
import { LINETYPES, WEIGHTS } from '../render/patterns';
import { clipPolygon } from './plot';

export type PdfLib = typeof import('pdfjs-dist');
type Loading = ReturnType<PdfLib['getDocument']>;
type Doc = Awaited<Loading['promise']>;
export type PdfPage = Awaited<ReturnType<Doc['getPage']>>;
export interface PdfFile { readonly doc: Doc; readonly pages: number; close(): Promise<void> }

/** Obraz ze strony: skąd wziąć piksele i gdzie leży. m przelicza kwadrat jednostkowy na milimetry kartki. */
export interface PdfImage { readonly source: unknown; readonly m: Mat; /** Kolor szablonu jednobarwnego; null = zwykły obraz. */ readonly ink: Color | null }

/** Strona PDF jako obiekty rysunku, w milimetrach papieru, od lewego dolnego rogu. */
export interface PdfDrawing {
  readonly w: number; readonly h: number; readonly drafts: Draft[]; readonly images: PdfImage[];
  /** Czego nie dało się przenieść i ile razy. */
  readonly skipped: Record<string, number>;
  /** Strona miała więcej obiektów, niż program przyjmuje. */
  readonly cut: boolean;
}

const MM = 25.4 / 72;
const LIMIT = 200_000;
/** Dokładność zamiany krzywych na łuki, w milimetrach papieru. */
const TOL = 0.01;
/** Wielkie litery typowego kroju mają 72% stopnia pisma; nasz tekst mierzy się ich wysokością. */
const CAP = 0.718;

/** Otwiera plik. Komunikaty błędów są dla użytkownika. */
export async function openPdf(lib: PdfLib, data: Uint8Array, options: Record<string, unknown> = {}): Promise<PdfFile> {
  const task = lib.getDocument({ data: data.slice(), verbosity: 0, ...options });
  try {
    const doc = await task.promise;
    return { doc, pages: doc.numPages, close: () => task.destroy() };
  } catch (e) {
    void task.destroy();
    const name = e instanceof Error ? e.name : '';
    if (name === 'PasswordException') throw new Error('Ten PDF jest zabezpieczony hasłem. Zapisz go bez hasła i wstaw ponownie');
    throw new Error('Nie udało się odczytać pliku PDF. Może być uszkodzony');
  }
}

export async function readPage(lib: PdfLib, file: PdfFile, number: number): Promise<PdfDrawing> {
  try { return await read(lib, file, number); } catch (e) {
    console.warn('Strona PDF', e);
    throw new Error('Nie udało się odczytać tej strony. Plik PDF może być uszkodzony');
  }
}

async function read(lib: PdfLib, file: PdfFile, number: number): Promise<PdfDrawing> {
  const page = await file.doc.getPage(number);
  const view = page.getViewport({ scale: 1 });
  const list = await page.getOperatorList({ intent: 'display', annotationMode: lib.AnnotationMode.ENABLE });
  const layers = await file.doc.getOptionalContentConfig({ intent: 'display' });
  const { OPS } = lib;
  const names = new Set<string>();
  const collect = ({ fnArray, argsArray }: OpList): void => {
    for (let i = 0; i < fnArray.length; i++) {
      const a = argsArray[i] as readonly unknown[];
      if (fnArray[i] === OPS.setFont) names.add(a[0] as string);
      else if (fnArray[i] === OPS.setGState) { for (const [key, value] of a[0] as [string, unknown][]) if (key === 'Font') names.add((value as string[])[0]!); }
      else if ((fnArray[i] === OPS.setFillColorN || fnArray[i] === OPS.setStrokeColorN) && a[0] === 'TilingPattern') collect(a[2] as OpList);
    }
  };
  collect(list);
  const fonts = new Map<string, FontInfo>();
  await Promise.all([...names].map((n) => new Promise<void>((done) => { page.commonObjs.get(n, (f: FontInfo) => { fonts.set(n, f); done(); }); })));
  const [a, b, c, d, e, f] = view.transform as [number, number, number, number, number, number];
  const reader = new PageReader(OPS, compose({ a: MM, b: 0, c: 0, d: -MM, e: 0, f: view.height * MM }, { a, b, c, d, e, f }), round(view.width * MM), round(view.height * MM), fonts, (p) => layers.isVisible(p as never));
  reader.run(list.fnArray, list.argsArray);
  return reader.result();
}

interface FontInfo { fontMatrix?: readonly number[] }
interface OpList { fnArray: ArrayLike<number>; argsArray: ArrayLike<Args | null | undefined> }
/** Obrys okna innego niż prostokąt; punkt jest w środku według reguły parzystości. */
type Shape = readonly (readonly Vec[])[];
interface State {
  m: Mat; clip: BBox; shapes: readonly Shape[];
  /** Układ, w którym opisane są desenie: strona albo formularz. */
  base: Mat;
  /** Argumenty desenia albo cieniowania, gdy zastępują kolor. */
  fillPattern: Args | null; strokePattern: boolean;
  /** Oknem jest napis: pokazujemy sam napis zamiast tego, co przez niego widać. */
  throughText: boolean;
  fill: Color | null; stroke: Color | null; fillAlpha: number; strokeAlpha: number;
  width: number; dash: readonly number[]; soft: boolean;
  font: FontInfo | null; size: number; spacing: number; words: number; stretch: number; leading: number; rise: number; mode: number;
}
type Args = readonly unknown[];
/** Fragment ścieżki w milimetrach: wierzchołki z łukami. */
interface Sub { pts: PVertex[]; closed: boolean }
interface Run { text: string; p: Vec; end: Vec; dir: Vec; size: number; color: Color }

const round = (n: number): number => Number(n.toFixed(4));
const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const mat = (x: unknown): Mat => { const [a, b, c, d, e, f] = x as ArrayLike<number> & Iterable<number>; return { a: num(a), b: num(b), c: num(c), d: num(d), e: num(e), f: num(f) }; };
const overlap = (a: BBox, b: BBox): BBox => ({ minX: Math.max(a.minX, b.minX), minY: Math.max(a.minY, b.minY), maxX: Math.min(a.maxX, b.maxX), maxY: Math.min(a.maxY, b.maxY) });
const corners = (b: ArrayLike<number>, m: Mat): BBox => boxOf([[0, 1], [2, 1], [2, 3], [0, 3]].map(([i, j]) => apply(m, v(b[i!]!, b[j!]!))));
const channels = (c: string): number[] => [1, 3, 5].map((i) => Number.parseInt(c.slice(i, i + 2), 16));
const hex = (list: readonly number[]): string => `#${list.map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
const isWhite = (c: Color): boolean => c !== 'fg' && channels(c).every((n) => n > 250);

/** Kolor po nałożeniu przezroczystości na białą kartkę. Czerń to u nas kolor pisma, który na ciemnym tle staje się jasny. */
function tint(c: unknown, alpha: number): Color | null {
  if (typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c) || alpha <= 0.02) return null;
  const list = channels(c).map((n) => 255 - (255 - n) * Math.min(alpha, 1));
  return list.every((n) => n < 24) ? 'fg' : hex(list);
}

/** Wykonuje operatory strony i zapisuje to, co rysują, jako obiekty. */
class PageReader {
  private readonly drafts: Draft[] = [];
  private readonly images: PdfImage[] = [];
  private readonly skipped = new Map<string, number>();
  private readonly seen = new Set<string>();
  private readonly stack: State[] = [];
  private readonly marks: boolean[] = [];
  /** Głębokość maski przezroczystości, której treść nie jest rysunkiem. */
  private masked = 0;
  private pendingClip = false;
  private s: State;
  private readonly start: State;
  // Tekst: macierz, położenie pióra i początek wiersza.
  private tm: Mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  private pen = v(0, 0);
  private line = v(0, 0);
  private last: Run | null = null;
  private readonly names: string[] = [];

  constructor(ops: PdfLib['OPS'], base: Mat, private readonly w: number, private readonly h: number, private readonly fonts: ReadonlyMap<string, FontInfo>, private readonly shown: (p: unknown) => boolean) {
    for (const [k, n] of Object.entries(ops)) this.names[n as number] = k;
    this.s = {
      m: base, base, clip: { minX: 0, minY: 0, maxX: w, maxY: h }, shapes: [], fillPattern: null, strokePattern: false, throughText: false, fill: '#000000', stroke: '#000000', fillAlpha: 1, strokeAlpha: 1, width: 1, dash: [], soft: false,
      font: null, size: 0, spacing: 0, words: 0, stretch: 1, leading: 0, rise: 0, mode: 0,
    };
    this.start = { ...this.s };
  }

  result(): PdfDrawing {
    this.endRun();
    return { w: this.w, h: this.h, drafts: this.drafts.filter((_, i) => !this.gone.has(i)), images: this.images, skipped: Object.fromEntries(this.skipped), cut: this.drafts.length >= LIMIT };
  }

  private skip(what: string): void { this.skipped.set(what, (this.skipped.get(what) ?? 0) + 1); }
  private get visible(): boolean { return !this.masked && !this.marks.includes(false); }
  private get inkFill(): Color | null { return tint(this.s.fill, this.s.fillAlpha); }
  /** Linia malowana cieniowaniem dostaje zwykły kolor pisma: ważniejszy jest jej przebieg. */
  private get inkStroke(): Color | null { return this.s.strokePattern ? 'fg' : tint(this.s.stroke, this.s.strokeAlpha); }
  private save(): void { this.stack.push({ ...this.s }); }
  private restore(): void { if (this.stack.length > (this.floors[this.floors.length - 1] ?? 0)) this.s = this.stack.pop()!; }
  /** Wejście do formularza albo adnotacji. Treść w środku nie może zdjąć stanu, który zapisano na zewnątrz. */
  private enter(): void { this.save(); this.floors.push(this.stack.length); }
  private leave(): void { this.stack.length = this.floors.pop() ?? 0; this.restore(); }
  private readonly floors: number[] = [];

  run(fns: ArrayLike<number>, args: ArrayLike<Args | null | undefined>): void {
    for (let i = 0; i < fns.length && this.drafts.length < LIMIT; i++) this.step(this.names[fns[i]!] ?? '', args[i] ?? []);
  }

  private step(op: string, a: Args): void {
    const { s } = this;
    switch (op) {
      case 'save': this.save(); return;
      case 'restore': this.restore(); return;
      case 'transform': s.m = compose(s.m, mat(a)); return;
      case 'setLineWidth': s.width = Math.abs(num(a[0])); return;
      case 'setDash': s.dash = Array.from(a[0] as ArrayLike<number> ?? [], num); return;
      case 'setGState': for (const [k, x] of a[0] as [string, unknown][]) this.gstate(k, x); return;
      case 'setStrokeRGBColor': case 'setStrokeTransparent': s.stroke = (a[0] as string | undefined) ?? null; s.strokePattern = false; return;
      case 'setFillRGBColor': case 'setFillTransparent': s.fill = (a[0] as string | undefined) ?? null; s.fillPattern = null; return;
      case 'setStrokeColorN': s.stroke = null; s.strokePattern = true; return;
      case 'setFillColorN': s.fill = null; s.fillPattern = a; return;
      case 'clip': case 'eoClip': this.pendingClip = true; return;
      case 'constructPath': this.path(this.names[num(a[0])] ?? '', (a[1] as (ArrayLike<number> | null)[] | null)?.[0] ?? null); return;
      case 'beginAnnotation': {
        // [id, prostokąt, przekształcenie, macierz]: adnotacja zaczyna od czystego stanu strony.
        this.enter();
        this.s = { ...this.start };
        if (a[1]) this.s.clip = overlap(this.s.clip, corners(a[1] as ArrayLike<number>, this.s.m));
        for (const t of [a[2], a[3]]) if (t) this.s.m = compose(this.s.m, mat(t));
        this.s.base = this.s.m;
        return;
      }
      case 'endAnnotation': this.leave(); return;
      case 'paintFormXObjectBegin':
        this.enter();
        if (a[0]) this.s.m = compose(this.s.m, mat(a[0]));
        this.s.base = this.s.m;
        if (a[1]) this.s.clip = overlap(this.s.clip, corners(a[1] as ArrayLike<number>, this.s.m));
        return;
      case 'paintFormXObjectEnd': this.leave(); return;
      case 'beginGroup': {
        const g = a[0] as { smask?: unknown; matrix?: unknown; bbox?: ArrayLike<number> };
        this.save();
        if (this.masked || g.smask) this.masked++;
        if (g.bbox) this.s.clip = overlap(this.s.clip, corners(g.bbox, g.matrix ? compose(s.m, mat(g.matrix)) : s.m));
        return;
      }
      case 'endGroup': if (this.masked) this.masked--; this.restore(); return;
      case 'beginMarkedContent': this.marks.push(true); return;
      case 'beginMarkedContentProps': this.marks.push(a[0] === 'OC' ? this.shown(a[1]) : true); return;
      case 'endMarkedContent': this.marks.pop(); return;
      case 'shadingFill': if (this.visible && !s.throughText) this.skip('cieniowania'); return;
      case 'paintSolidColorImageMask': this.fill([{ pts: [v(0, 0), v(1, 0), v(1, 1), v(0, 1)].map((p) => apply(s.m, p)), closed: true }]); return;
      case 'paintImageXObject': case 'paintInlineImageXObject': this.image(a[0], null); return;
      case 'paintImageMaskXObject': this.image(a[0], this.inkFill); return;
      case 'paintImageXObjectRepeat': case 'paintImageMaskXObjectRepeat': {
        const mask = op === 'paintImageMaskXObjectRepeat';
        const at = a[a.length - 1] as ArrayLike<number>;
        const [sx, kx, ky, sy] = mask ? [num(a[1]), num(a[2]), num(a[3]), num(a[4])] : [num(a[1]), 0, 0, num(a[2])];
        for (let i = 0; i < at.length; i += 2) this.image(a[0], mask ? this.inkFill : null, { a: sx!, b: kx!, c: ky!, d: sy!, e: at[i]!, f: at[i + 1]! });
        return;
      }
      case 'paintImageMaskXObjectGroup': for (const i of a[0] as { transform: unknown }[]) this.image(i, this.inkFill, mat(i.transform)); return;
      case 'paintInlineImageXObjectGroup': if (this.visible) this.skip('złożone obrazy'); return;
      default: this.text(op, a);
    }
  }

  private gstate(key: string, x: unknown): void {
    const { s } = this;
    if (key === 'LW') s.width = Math.abs(num(x));
    else if (key === 'D') s.dash = Array.from((x as [ArrayLike<number>])[0] ?? [], num);
    else if (key === 'SMask') s.soft = !!x;
    else if (key === 'CA') s.strokeAlpha = num(x);
    else if (key === 'ca') s.fillAlpha = num(x);
    else if (key === 'Font') { const [name, size] = x as [string, number]; s.font = this.fonts.get(name) ?? null; s.size = num(size); }
  }

  private image(source: unknown, ink: Color | null, local?: Mat): void {
    const m = local ? compose(this.s.m, local) : this.s.m;
    const box = corners([0, 0, 1, 1], m);
    const seen = overlap(box, this.s.clip);
    if (!this.visible || isEmpty(seen) || Math.max(box.maxX - box.minX, box.maxY - box.minY) < 0.2) return;
    this.images.push({ source, m, ink });
  }

  // ── Ścieżki ───────────────────────────────────────────────────────────────

  private path(op: string, data: ArrayLike<number> | null): void {
    const subs = data ? this.subpaths(data) : [];
    const strokes = /stroke/i.test(op);
    const fills = /fill/i.test(op);
    if (/^close/.test(op)) for (const q of subs.slice(-1)) q.closed = true;
    if (this.visible) {
      if (fills) this.fill(subs, strokes);
      if (strokes) this.stroke(subs);
    }
    if (this.pendingClip) {
      this.pendingClip = false;
      const loops = subs.map((q) => flattenPath({ pts: q.pts, closed: true }, 0.05).slice(0, -1)).filter((l) => l.length > 2);
      this.s.clip = loops.length ? overlap(this.s.clip, boxOf(loops.flat())) : { ...emptyBox() };
      // Bardzo złożony kształt (np. mapa) zostaje przy swoim prostokącie, bo liczyłby się zbyt długo.
      if (loops.length && !(loops.length === 1 && isUpright(loops[0]!)) && loops.reduce((n, l) => n + l.length, 0) <= 600) this.s.shapes = [...this.s.shapes, loops];
    }
  }

  private subpaths(d: ArrayLike<number>): Sub[] {
    const { m } = this.s;
    const out: Sub[] = [];
    let cur: Sub | null = null;
    let at = v(0, 0);
    const p = (i: number) => apply(m, v(d[i]!, d[i + 1]!));
    // Punkt końcowy ostatniego boku dopisujemy dopiero przy zamykaniu kawałka.
    const finish = () => {
      if (!cur) return;
      const { pts } = cur;
      const last = pts[pts.length - 1];
      if (!last || last.bulge || dist(last, at) > 1e-9) pts.push({ x: at.x, y: at.y });
      if (pts.length > 1 && dist(pts[0]!, pts[pts.length - 1]!) < 1e-6 && pts.length > 2) { pts.pop(); cur.closed = true; }
      out.push(cur);
      cur = null;
    };
    const begin = (): Sub => (cur ??= { pts: [], closed: false });
    for (let i = 0; i < d.length;) {
      switch (d[i++]) {
        case 0: finish(); at = p(i); i += 2; break;
        case 1: { const q = p(i); i += 2; if (dist(at, q) > 1e-9) { begin().pts.push({ x: at.x, y: at.y }); at = q; } else begin(); break; }
        case 2: { const [b, c, e] = [p(i), p(i + 2), p(i + 4)]; i += 6; cubicToArcs([at, b, c, e], TOL, begin().pts); at = e; break; }
        case 3: { const [b, e] = [p(i), p(i + 2)]; i += 4; cubicToArcs([at, lerp(at, b, 2 / 3), lerp(e, b, 2 / 3), e], TOL, begin().pts); at = e; break; }
        case 4: {
          const start = (cur as Sub | null)?.pts[0];
          finish();
          const done = out[out.length - 1];
          if (done && start) { done.closed = true; at = v(start.x, start.y); }
          break;
        }
        default: return out;
      }
    }
    finish();
    return out;
  }

  private stroke(subs: readonly Sub[]): void {
    const color = this.inkStroke;
    if (!color || isWhite(color)) return;
    const wide = this.s.width * scaleOf(this.s.m);
    const look = { color, weight: weightOf(wide), ...dashes(this.s.dash.map((n) => n * scaleOf(this.s.m)), wide) };
    for (const q of subs) for (const piece of this.inside(q)) {
      const { closed } = piece;
      let { pts } = piece;
      if (pts.length < 2) continue;
      if (wide > WIDEST) pts = pts.map((x) => ({ ...x, wide: [wide, wide] as const }));
      const k = pts.some((x) => x.bulge) && wide <= WIDEST ? commonCircle(pts, closed) : null;
      if (k) this.put(k.a1 - k.a0 > 6.28 ? { type: 'circle', c: k.c, r: k.r, ...look } : { type: 'arc', c: k.c, r: k.r, a0: k.a0, a1: k.a1, ...look });
      else if (pts.length === 2 && !pts[0]!.bulge && wide <= WIDEST) this.put({ type: 'line', a: v(pts[0]!.x, pts[0]!.y), b: v(pts[1]!.x, pts[1]!.y), ...look });
      else this.put({ type: 'polyline', pts, closed: closed && pts.length > 2, ...look });
    }
  }

  private fill(subs: readonly Sub[], outlined = false): void {
    if (!this.visible) return;
    if (this.s.throughText) return;
    if (this.s.fillPattern) { this.tiles(this.s.fillPattern, subs); return; }
    const color = this.inkFill;
    if (color && isWhite(color) && this.s.fillAlpha > 0.98 && !this.s.soft) { this.cover(subs); return; }
    if (!color || isWhite(color)) return;
    // Maska zwykle zostawia z takiego pola cień albo przejście; pełny kolor zakryłby rysunek.
    if (this.s.soft) { this.skip('maski przezroczystości'); return; }
    const loops: { pts: PVertex[]; closed: true }[] = [];
    for (const q of subs) {
      const thin = q.pts.length === 4 ? asLine(q.pts) : null;
      if (thin) {
        for (const c of this.inside({ pts: [thin.a, thin.b], closed: false })) this.put({ type: 'line', a: v(c.pts[0]!.x, c.pts[0]!.y), b: v(c.pts[1]!.x, c.pts[1]!.y), color, weight: weightOf(thin.width) });
        continue;
      }
      if (q.pts.length < (q.pts.some((x) => x.bulge) ? 2 : 3)) continue;
      // Półprzezroczyste pole pokazuje plan pod spodem. U nas pole jest pełne, więc zostaje z niego sam obrys.
      if (this.s.fillAlpha < 0.9) {
        if (!outlined) for (const x of this.inside({ ...q, closed: true })) this.put({ type: 'polyline', pts: x.pts, closed: x.closed, color: tint(this.s.fill, 1), weight: 0.25 });
        continue;
      }
      const flat = flattenPath({ pts: q.pts, closed: true }, 0.02);
      const place = this.place(boxOf(flat));
      if (place === 'out') continue;
      // Pole zakrywające całe okno przyjmuje jego kształt; tak programy zapisują pola o krzywych brzegach.
      const shape = this.s.shapes[this.s.shapes.length - 1];
      if (shape && shape.every((l) => l.every((p) => insideLoops(p, [flat]) || touches(p, flat)))) { for (const l of shape) loops.push({ pts: l.map((p) => ({ ...p })), closed: true }); continue; }
      if (shape && !flat.some((p) => this.s.shapes.every((x) => insideLoops(p, x))) && !shape.some((l) => l.some((p) => insideLoops(p, [flat])))) continue;
      if (place === 'in') { loops.push({ pts: q.pts, closed: true }); continue; }
      const cut = clipPolygon(flat.slice(0, -1).flatMap((x) => [x.x, x.y]), this.s.clip);
      const pts = Array.from({ length: cut.length / 2 }, (_, i) => v(cut[i * 2]!, cut[i * 2 + 1]!));
      if (pts.length > 2) loops.push({ pts, closed: true });
    }
    if (loops.length) this.put({ type: 'hatch', loops, pattern: 'SOLID', scale: 1, angle: 0, color });
  }

  /**
   * Białe pole zakrywa ciemne, które leży pod nim: całe znika, a w większym powstaje otwór.
   * Tak bywają zapisane ramki, a bez tego czarny prostokąt zasłoniłby cały rysunek.
   */
  private cover(subs: readonly Sub[]): void {
    for (const q of subs) {
      if (q.pts.length < 3) continue;
      const flat = flattenPath({ pts: q.pts, closed: true }, 0.02);
      const box = overlap(boxOf(flat), this.s.clip);
      const upright = isUpright(flat.slice(0, -1)) && !this.s.shapes.length;
      if (isEmpty(box) || !upright) continue;
      const hole = [v(box.minX, box.minY), v(box.maxX, box.minY), v(box.maxX, box.maxY), v(box.minX, box.maxY)];
      // Wystarczą ostatnie pola: ramka i jej wnętrze powstają tuż po sobie.
      for (const i of this.solids.slice(-300)) {
        const d = this.drafts[i]!;
        if (d.type !== 'hatch' || this.gone.has(i)) continue;
        const outer = d.loops.map((l) => flattenPath({ ...l, closed: true }, 0.05));
        const b = boxOf(outer.flat());
        const e = 1e-3;
        if (box.minX <= b.minX + e && box.minY <= b.minY + e && box.maxX >= b.maxX - e && box.maxY >= b.maxY - e) this.gone.add(i);
        else if (hole.every((p) => insideLoops(p, outer))) this.drafts[i] = { ...d, loops: [...d.loops, { pts: hole, closed: true }] };
      }
    }
  }
  /** Numery wypełnień na liście obiektów i tych, które zostały zakryte. */
  private readonly solids: number[] = [];
  private readonly gone = new Set<number>();

  private place(b: BBox): 'in' | 'out' | 'cut' {
    const c = this.s.clip;
    const e = 1e-3;
    if (b.minX >= c.minX - e && b.minY >= c.minY - e && b.maxX <= c.maxX + e && b.maxY <= c.maxY + e) return 'in';
    return b.maxX < c.minX || b.maxY < c.minY || b.minX > c.maxX || b.minY > c.maxY || isEmpty(c) ? 'out' : 'cut';
  }

  /** Deseń: powtarza jego treść w każdym kafelku, który styka się z polem. */
  private tiles(p: Args, subs: readonly Sub[]): void {
    if (p[0] !== 'TilingPattern') { this.skip('cieniowania'); return; }
    const [, ink, list, matrix, bbox, xs, ys, paint] = p as [string, unknown, OpList, unknown, ArrayLike<number>, number, number, number];
    const loops = subs.map((q) => flattenPath({ pts: q.pts, closed: true }, 0.05).slice(0, -1)).filter((l) => l.length > 2);
    const area = loops.length ? overlap(this.s.clip, boxOf(loops.flat())) : emptyBox();
    if (isEmpty(area)) return;
    const m = matrix ? compose(this.s.base, mat(matrix)) : this.s.base;
    const [sx, sy] = [Math.abs(num(xs)), Math.abs(num(ys))];
    if (!sx || !sy || Math.abs(det(m)) < 1e-12 || this.depth > 2) { this.skip('desenie'); return; }
    const own = corners([area.minX, area.minY, area.maxX, area.maxY], inverse(m));
    const [i0, i1] = [Math.floor((own.minX - bbox[2]!) / sx) + 1, Math.ceil((own.maxX - bbox[0]!) / sx) - 1];
    const [j0, j1] = [Math.floor((own.minY - bbox[3]!) / sy) + 1, Math.ceil((own.maxY - bbox[1]!) / sy) - 1];
    // Gęsty raster to dla oka odcień, a dla rysunku setki tysięcy zbędnych obiektów.
    if ((i1 - i0 + 1) * (j1 - j0 + 1) * list.fnArray.length > 60_000) { this.skip('desenie'); return; }
    const cell = corners(bbox, IDENTITY_AT);
    const color = paint === 2 && typeof ink === 'string' ? ink : '#000000';
    const [tm, pen, line] = [this.tm, this.pen, this.line];
    this.depth++;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      this.enter();
      const at = compose(m, translation(v(i * sx, j * sy)));
      Object.assign(this.s, { ...this.start, m: at, base: at, clip: overlap(area, corners([cell.minX, cell.minY, cell.maxX, cell.maxY], at)), fill: color, stroke: color, shapes: loops.length === 1 && isUpright(loops[0]!) ? this.s.shapes : [...this.s.shapes, loops] });
      this.run(list.fnArray, list.argsArray);
      this.leave();
    }
    this.depth--;
    [this.tm, this.pen, this.line] = [tm, pen, line];
  }
  private depth = 0;

  /** Widoczne części ścieżki. Przycięte boki krzywe zamieniają się w krótkie odcinki. */
  private inside(q: Sub): Sub[] {
    return this.s.shapes.reduce<Sub[]>((list, shape) => list.flatMap((x) => within(x, shape)), this.insideBox(q));
  }

  private insideBox(q: Sub): Sub[] {
    if (q.pts.length < 2) return [];
    const flat = flattenPath({ pts: q.pts, closed: q.closed }, 0.02);
    const place = this.place(boxOf(flat));
    if (place !== 'cut') return place === 'in' ? [q] : [];
    const out: Sub[] = [];
    for (let i = 1; i < flat.length; i++) {
      const c = clipSegment(flat[i - 1]!.x, flat[i - 1]!.y, flat[i]!.x, flat[i]!.y, this.s.clip);
      if (!c || Math.hypot(c[2] - c[0], c[3] - c[1]) < 1e-9) continue;
      const pts = out[out.length - 1]?.pts;
      const end = pts?.[pts.length - 1];
      if (pts && end && Math.hypot(end.x - c[0], end.y - c[1]) < 1e-6) pts.push(v(c[2], c[3])); else out.push({ pts: [v(c[0], c[1]), v(c[2], c[3])], closed: false });
    }
    return out;
  }

  private put(d: Draft): void {
    if (d.type === 'line') {
      const key = [d.a, d.b].map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).sort().join('|');
      if (this.seen.has(key)) return;
      this.seen.add(key);
    }
    if (d.type === 'hatch') this.solids.push(this.drafts.length);
    this.drafts.push(d);
  }

  // ── Teksty ────────────────────────────────────────────────────────────────

  private text(op: string, a: Args): void {
    const { s } = this;
    const move = (x: number, y: number) => { this.line = v(this.line.x + x, this.line.y + y); this.pen = this.line; };
    switch (op) {
      // Tryby od 4 wzwyż robią z napisu okno; działa ono po zakończeniu tekstu.
      case 'endText': if (this.textWindow) s.throughText = true; this.textWindow = false; return;
      case 'beginText': this.tm = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }; this.pen = this.line = v(0, 0); return;
      case 'setTextMatrix': this.tm = mat(a[0]); this.pen = this.line = v(0, 0); return;
      case 'moveText': move(num(a[0]), num(a[1])); return;
      case 'setLeadingMoveText': s.leading = num(a[1]); move(num(a[0]), num(a[1])); return;
      case 'setLeading': s.leading = -num(a[0]); return;
      case 'nextLine': move(0, s.leading); return;
      case 'setCharSpacing': s.spacing = num(a[0]); return;
      case 'setWordSpacing': s.words = num(a[0]); return;
      case 'setHScale': s.stretch = num(a[0]) / 100; return;
      case 'setTextRise': s.rise = num(a[0]); return;
      case 'setTextRenderingMode': s.mode = num(a[0]); return;
      case 'setFont': s.font = this.fonts.get(a[0] as string) ?? null; s.size = num(a[1]); return;
      case 'showText': case 'showSpacedText': this.show(a[0] as Args); return;
      default:
    }
  }

  private show(glyphs: Args): void {
    const { s } = this;
    const m = compose(s.m, this.tm);
    const unit = s.font?.fontMatrix?.[0] ?? 0.001;
    const place = (x: number): Vec => apply(m, v(x, this.pen.y + s.rise));
    const sign = s.size * s.stretch < 0 ? -1 : 1;
    const dir = norm(mul(applyDir(m, v(1, 0)), sign));
    const up = applyDir(m, v(0, Math.abs(s.size)));
    const own = Math.abs(cross(dir, up));
    // Czcionka z własną skalą nie mówi, ile ma stopień pisma; przeciętna litera zajmuje nieco ponad jego połowę.
    const letters = glyphs.filter((g) => g && typeof g === 'object') as { width?: number }[];
    const size = Math.abs(unit - 0.001) < 1e-4 ? own : (own * unit * letters.reduce((n, g) => n + num(g.width), 0)) / (letters.length || 1) / 0.55;
    // Tryb 3 to niewidoczny tekst, który programy OCR kładą na skanach; 7 służy tylko do przycinania.
    const color = s.mode === 3 ? null : s.mode === 7 || (s.fillPattern && s.mode % 4 !== 1) ? 'fg' : s.mode % 4 === 1 ? this.inkStroke : this.inkFill;
    if (s.mode > 3) this.textWindow = true;
    const draw = this.visible && color && !isWhite(color) && size > 0.05;
    let x = this.pen.x;
    let from = x;
    let text = '';
    let end = x;
    if ((s.font as { vertical?: boolean } | null)?.vertical) { if (draw) this.skip('teksty pionowe'); return; }
    const flush = () => { if (text.trim() && draw) this.addRun({ text, p: place(from), end: place(end), dir, size, color }); text = ''; };
    for (const g of glyphs) {
      if (typeof g === 'number') {
        const gap = -g / 1000;
        if (gap > 1.2 || gap < -1.5) flush(); else if (gap > 0.2 && text && !text.endsWith(' ')) text += ' ';
        x += gap * s.size * s.stretch;
        continue;
      }
      const { unicode = '', width = 0, isSpace = false } = (g ?? {}) as { unicode?: string; width?: number; isSpace?: boolean };
      if (!text) from = x;
      text += unicode;
      x += (width * unit * s.size + (isSpace ? s.words : 0) + s.spacing) * s.stretch;
      if (unicode.trim()) end = x - s.spacing * s.stretch;
    }
    flush();
    this.pen = v(x, this.pen.y);
  }

  /** Programy zapisują wiersz po kawałku, a nawet po jednej literze; tu wraca do całości. */
  private textWindow = false;
  private addRun(r: Run): void {
    const mid = lerp(r.p, r.end, 0.5);
    if (this.place({ minX: mid.x, minY: mid.y, maxX: mid.x, maxY: mid.y }) === 'out' || !this.s.shapes.every((l) => insideLoops(mid, l))) return;
    const l = this.last;
    if (l && l.color === r.color && Math.abs(l.size - r.size) < 0.02 * r.size && dot(l.dir, r.dir) > 0.9999) {
      const d = sub(r.p, l.end);
      const [along, across] = [dot(d, r.dir) / r.size, Math.abs(cross(r.dir, d)) / r.size];
      if (across < 0.1 && along > -0.2 && along < 0.9) {
        this.last = { ...l, text: l.text + (along > 0.17 && !/\s$/.test(l.text) && !/^\s/.test(r.text) ? ' ' : '') + r.text, end: r.end };
        return;
      }
    }
    this.endRun();
    this.last = r;
  }

  private endRun(): void {
    const r = this.last;
    this.last = null;
    if (!r) return;
    const lead = r.text.length - r.text.trimStart().length;
    const text = r.text.trim().replace(/[\u00a0\u2000-\u200a]/g, ' ').replace(/[\ufb00-\ufb06]/g, (c) => c.normalize('NFKC')).replace(/[\u0000-\u001f\u00ad\u200b-\u200f\ufeff]/g, '');
    // Czcionka bez opisu znaków daje kody prywatne albo znaki zastępcze: nie wiadomo, co jest napisane.
    const lost = [...text].filter((c) => /[\ue000-\uf8ff\ufffd]/.test(c)).length;
    if (!text || lost * 2 >= text.length) { this.skip('teksty bez opisu znaków'); return; }
    const h = r.size * CAP;
    const p = lead ? add(r.p, mul(r.dir, (dist(r.p, r.end) * lead) / r.text.trimEnd().length)) : r.p;
    if ([...text].filter((c) => !hasGlyph(c)).length * 2 > text.length) { this.skip('teksty w innym alfabecie'); return; }
    const natural = textWidth(text) * h;
    const width = natural > 0 ? Math.min(5, Math.max(0.2, Number((dist(p, r.end) / natural).toFixed(3)))) : 1;
    this.put({ type: 'text', p, text, h, rot: angleOf(r.dir), ha: 'left', va: 'base', color: r.color, ...(Math.abs(width - 1) > 0.01 && { width }) });
  }
}

const IDENTITY_AT: Mat = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** Prostokąt o bokach równoległych do kartki: wystarcza mu zwykłe przycięcie. */
function isUpright(l: readonly Vec[]): boolean {
  const b = boxOf(l);
  return l.length <= 5 && l.every((p) => (Math.abs(p.x - b.minX) < 1e-3 || Math.abs(p.x - b.maxX) < 1e-3) && (Math.abs(p.y - b.minY) < 1e-3 || Math.abs(p.y - b.maxY) < 1e-3));
}
const touches = (p: Vec, l: readonly Vec[]): boolean => l.some((a, i) => distanceTo(seg(a, l[(i + 1) % l.length]!), p) < 1e-3);

/** Części ścieżki leżące wewnątrz kształtu. Ścieżka, która nie dotyka jego brzegu, zostaje bez zmian razem z łukami. */
function within(q: Sub, shape: Shape): Sub[] {
  const flat = flattenPath({ pts: q.pts, closed: q.closed }, 0.02);
  const out: Sub[] = [];
  let whole = true;
  for (let i = 1; i < flat.length; i++) {
    const [a, b] = [flat[i - 1]!, flat[i]!];
    const d = sub(b, a);
    const cuts = [0, 1];
    for (const l of shape) for (let k = 0; k < l.length; k++) {
      const [c, e] = [l[k]!, l[(k + 1) % l.length]!];
      const s = sub(e, c);
      const z = cross(d, s);
      if (Math.abs(z) < 1e-12) continue;
      const [t, u] = [cross(sub(c, a), s) / z, cross(sub(c, a), d) / z];
      if (t > 1e-9 && t < 1 - 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) cuts.push(t);
    }
    cuts.sort((x, y) => x - y);
    for (let k = 1; k < cuts.length; k++) {
      const [t0, t1] = [cuts[k - 1]!, cuts[k]!];
      if (t1 - t0 < 1e-9) continue;
      if (!insideLoops(lerp(a, b, (t0 + t1) / 2), shape)) { whole = false; continue; }
      const [p, r] = [lerp(a, b, t0), lerp(a, b, t1)];
      const pts = out[out.length - 1]?.pts;
      const end = pts?.[pts.length - 1];
      // Kawałki, które się stykają na tej samej prostej, zostają jednym odcinkiem.
      if (pts && end && dist(end, p) < 1e-6) { if (k > 1) pts[pts.length - 1] = r; else pts.push(r); } else out.push({ pts: [p, r], closed: false });
    }
  }
  return whole ? [q] : out;
}

const WIDEST = WEIGHTS[WEIGHTS.length - 1]!.mm * 1.25;
const weightOf = (mm: number): number => WEIGHTS.reduce((a, b) => (Math.abs(b.mm - mm) < Math.abs(a.mm - mm) ? b : a)).mm;

/** Cienki, długi czworokąt to linia zapisana jako pole; oddajemy jej oś, żeby dało się do niej przyciągać. */
function asLine(p: readonly PVertex[]): { a: Vec; b: Vec; width: number } | null {
  if (p.some((x) => x.bulge)) return null;
  const [s0, s1, s2, s3] = [0, 1, 2, 3].map((i) => dist(p[i]!, p[(i + 1) % 4]!)) as [number, number, number, number];
  const [long, short] = s0 + s2 > s1 + s3 ? [[s0, s2], [s1, s3]] as const : [[s1, s3], [s0, s2]] as const;
  const width = (short[0] + short[1]) / 2;
  if (width > 1.5 || Math.min(...long) < width * 5 || Math.abs(long[0] - long[1]) > width * 2 + 0.01 || Math.abs(short[0] - short[1]) > width * 0.3 + 0.005) return null;
  const i = s0 + s2 > s1 + s3 ? 0 : 1;
  const [a, b] = [lerp(p[i]!, p[(i + 3) % 4]!, 0.5), lerp(p[i + 1]!, p[(i + 2) % 4]!, 0.5)];
  // Boki muszą być równoległe, inaczej to klin.
  const u = norm(sub(b, a));
  const across = Math.abs(cross(u, sub(p[i]!, p[(i + 3) % 4]!)));
  return across > width * 0.6 || width < 0.02 ? { a, b, width } : null;
}

/** Najbliższy z wbudowanych rodzajów linii i jego skala. */
function dashes(list: readonly number[], width: number): { linetype?: string; ltScale?: number } {
  const all = list.length % 2 ? [...list, ...list] : list;
  const period = all.reduce((n, x) => n + x, 0);
  if (!all.length || period < 0.15 || !all.some((x, i) => i % 2 && x > 0.05)) return {};
  const marks = all.filter((_, i) => i % 2 === 0);
  const dots = (n: number) => n <= Math.max(width * 1.2, 0.1);
  const linetype = all.length >= 6 ? 'PHANTOM' : all.length === 4 && Math.max(...marks) > Math.min(...marks) * 1.5 ? (dots(Math.min(...marks)) ? 'DASHDOT' : 'CENTER') : dots(marks[0]!) ? 'DOT' : period >= 6 ? 'DASHED' : 'HIDDEN';
  const base = LINETYPES[linetype]!.dashes.reduce((n, x) => n + Math.abs(x), 0);
  const scale = Math.min(6, Math.max(0.1, Number(((all.length === 4 && linetype === 'HIDDEN' ? period / 2 : period) / base).toFixed(2))));
  return { linetype, ...(Math.abs(scale - 1) > 0.05 && { ltScale: scale }) };
}

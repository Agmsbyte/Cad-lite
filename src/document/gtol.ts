import { type Curve, arc, seg } from '../geometry/curves';
import { type Vec, TAU, add, angleOf, dist, dot, mul, norm, perp, polar, sub, v } from '../geometry/vec';
import { isMark, normalAt, stands } from './finish';
import { type LeaderShape, leaderSide } from './leader';
import { textWidth } from './strokeFont';
import { type FrameRow, type GeoKind, type LeaderEnt, type Settings, paperUnit } from './types';

/**
 * Tolerancje geometryczne według ISO 1101 i bazy według ISO 5459. Ramka i baza są odnośnikami o własnym wyglądzie.
 * Wymiary podajemy w wysokościach pisma; wiersz ramki ma wysokość 2.
 */

type Frame = LeaderEnt & { frame: NonNullable<LeaderEnt['frame']> };
type Datum = LeaderEnt & { datum: NonNullable<LeaderEnt['datum']> };
export const isFrame = (e: { type: string }): e is Frame => e.type === 'leader' && (e as LeaderEnt).look === 'frame';
export const isDatum = (e: { type: string }): e is Datum => e.type === 'leader' && (e as LeaderEnt).look === 'datum';

// ── Symbole ─────────────────────────────────────────────────────────────────

const line = (x1: number, y1: number, x2: number, y2: number): Curve => seg(v(x1, y1), v(x2, y2));
const ring = (r: number): Curve => arc(v(0, 0), r, 0, TAU);
const slant = (x: number, half: number): Curve => line(x - half * 0.5, -half * 0.866, x + half * 0.5, half * 0.866);
/** Strzałka bicia: linia z pełnym grotem. */
const run = (x: number, y: number): { c: Curve; f: Vec[] } => {
  const [a, b] = [v(x, y), v(x + 0.75, y + 1.1)];
  const d = norm(sub(b, a));
  const w = mul(perp(d), 0.17);
  const back = sub(b, mul(d, 0.5));
  return { c: seg(a, b), f: [b, add(back, w), sub(back, w)] };
};

export interface GeoDef {
  label: string;
  /** Czy tolerancja odnosi się do baz: nigdy, zawsze albo zależnie od potrzeby. */
  refs: 'none' | 'need' | 'may';
  /** Czy pole tolerancji może być walcem, czyli czy wolno dać Ø przed wartością. */
  dia: boolean;
  /** Litera czcionki gdt, którą zapisuje ten symbol AutoCAD. */
  gdt: string;
  /** Rysunek wokół środka komórki. */
  curves: readonly Curve[]; fills?: readonly Vec[][];
}
const R = [run(-0.4, -0.55), run(-0.75, -0.55), run(0.02, -0.55)] as const;
export const GEO: Record<GeoKind, GeoDef> = {
  straight: { label: 'Prostoliniowość', refs: 'none', dia: true, gdt: 'u', curves: [line(-0.7, 0, 0.7, 0)] },
  flat: { label: 'Płaskość', refs: 'none', dia: false, gdt: 'c', curves: [line(-0.8, -0.4, 0.35, -0.4), line(0.35, -0.4, 0.8, 0.4), line(0.8, 0.4, -0.35, 0.4), line(-0.35, 0.4, -0.8, -0.4)] },
  round: { label: 'Okrągłość', refs: 'none', dia: false, gdt: 'e', curves: [ring(0.55)] },
  cylinder: { label: 'Walcowość', refs: 'none', dia: false, gdt: 'g', curves: [ring(0.4), slant(-0.46, 0.75), slant(0.46, 0.75)] },
  line: { label: 'Kształt linii', refs: 'may', dia: false, gdt: 'k', curves: [arc(v(0, -0.35), 0.72, 0, Math.PI)] },
  surface: { label: 'Kształt powierzchni', refs: 'may', dia: false, gdt: 'd', curves: [arc(v(0, -0.35), 0.72, 0, Math.PI), line(-0.72, -0.35, 0.72, -0.35)] },
  parallel: { label: 'Równoległość', refs: 'need', dia: true, gdt: 'f', curves: [slant(-0.24, 0.72), slant(0.24, 0.72)] },
  square: { label: 'Prostopadłość', refs: 'need', dia: true, gdt: 'b', curves: [line(-0.7, -0.55, 0.7, -0.55), line(0, -0.55, 0, 0.65)] },
  angle: { label: 'Nachylenie', refs: 'need', dia: true, gdt: 'a', curves: [line(-0.7, -0.45, 0.7, -0.45), line(-0.7, -0.45, 0.55, 0.45)] },
  position: { label: 'Pozycja', refs: 'may', dia: true, gdt: 'j', curves: [ring(0.42), line(-0.75, 0, 0.75, 0), line(0, -0.75, 0, 0.75)] },
  coaxial: { label: 'Współosiowość', refs: 'need', dia: true, gdt: 'r', curves: [ring(0.32), ring(0.62)] },
  symmetry: { label: 'Symetria', refs: 'need', dia: false, gdt: 'i', curves: [line(-0.75, 0, 0.75, 0), line(-0.42, 0.34, 0.42, 0.34), line(-0.42, -0.34, 0.42, -0.34)] },
  runout: { label: 'Bicie obwodowe', refs: 'need', dia: false, gdt: 'h', curves: [R[0].c], fills: [R[0].f] },
  total: { label: 'Bicie całkowite', refs: 'need', dia: false, gdt: 't', curves: [R[1].c, R[2].c, line(-0.75, -0.55, 0.02, -0.55)], fills: [R[1].f, R[2].f] },
};

// ── Wartości ────────────────────────────────────────────────────────────────

/** Litera w kółku jest jednym znakiem: Ⓐ to U+24B6. */
export const ringed = (letter: string): string => String.fromCharCode(0x24b6 + letter.charCodeAt(0) - 65);
const RINGED = /[\u24b6-\u24cf]/;
const unring = (ch: string): string => String.fromCharCode(ch.charCodeAt(0) - 0x24b6 + 65);

export interface Value { dia: boolean; value: string; mod: string }
export function splitValue(s: string): Value {
  const m = /^\s*(Ø?)(.*?)([\u24b6-\u24cf]?)\s*$/.exec(s)!;
  return { dia: !!m[1], value: m[2]!.trim(), mod: m[3] ? unring(m[3]) : '' };
}
export const joinValue = ({ dia, value, mod }: Value, s: Settings): string => `${dia ? 'Ø' : ''}${value.trim().replace(/[.,]/, s.comma ? ',' : '.')}${mod ? ringed(mod) : ''}`;

/** Co jest nie tak z wierszem ramki; null = wszystko w porządku. */
export function checkRow(r: FrameRow): string | null {
  const g = GEO[r.kind];
  const { dia, value } = splitValue(r.value);
  if (!/^\d+([.,]\d+)?$/.test(value) || !(Number(value.replace(',', '.')) > 0)) return 'Wpisz wartość tolerancji, np. 0,05';
  if (dia && !g.dia) return `${g.label} nie ma pola w kształcie walca, więc bez Ø`;
  if (g.refs === 'none' && r.refs.length) return `${g.label} nie odnosi się do bazy`;
  if (g.refs === 'need' && !r.refs.length) return `${g.label} wymaga bazy, np. A`;
  if (new Set(r.refs).size < r.refs.length) return 'Baza powtarza się w wierszu';
  return null;
}

/** Litery baz użyte w ramce; „A-B” to baza wspólna z dwóch. */
export const lettersOf = (refs: readonly string[]): string[] => refs.flatMap((r) => r.match(/[A-Z]+[0-9]*/g) ?? []);

/** Pierwsza wolna litera. Norma odradza I, O, Q i X, bo mylą się z cyframi i krzyżykiem. */
export function nextDatum(list: Iterable<{ type: string }>): string {
  const used = new Set([...list].flatMap((e) => (isDatum(e) ? [e.text] : [])));
  const letters = 'ABCDEFGHJKLMNPRSTUVWYZ'.split('');
  return [...letters, ...letters.map((l) => l + l)].find((l) => !used.has(l)) ?? 'A';
}

// ── Wygląd ──────────────────────────────────────────────────────────────────

/** Napis z literami w kółkach: kawałki tekstu i kółka od lewej, w wysokościach pisma. */
function pieces(s: string): { width: number; list: { x: number; text: string; ring: boolean }[] } {
  const list: { x: number; text: string; ring: boolean }[] = [];
  let x = 0;
  for (const part of s.split(/([\u24b6-\u24cf])/).filter(Boolean)) {
    const inRing = RINGED.test(part);
    list.push({ x, text: inRing ? unring(part) : part, ring: inRing });
    x += inRing ? 1.5 : textWidth(part);
  }
  return { width: x, list };
}

const pointer = (tip: Vec, from: Vec, size: number, end: LeaderEnt['end']): Vec[][] => {
  if (end === 'none' || dist(tip, from) < size * 0.8) return [];
  if (end === 'dot') return [Array.from({ length: 16 }, (_, i) => polar(tip, (i * TAU) / 16, size / 4))];
  const d = norm(sub(tip, from));
  const back = add(tip, mul(d, -size));
  const w = mul(perp(d), size / 6);
  return [[tip, add(back, w), sub(back, w)]];
};

/** Droga od strzałki do ramki: prostopadle od krawędzi i poziomo do boku ramki. at to punkt, w którym ramka się zaczyna. */
function route(e: Frame, h: number, arrow: number): { path: Vec[]; at: Vec; side: 1 | -1 } {
  const tip = e.tips[0]!;
  if (e.tips.length === 1 && stands(e)) return { path: [], at: e.at, side: 1 };
  const gap = 1.2 * h;
  const { at } = e;
  const { n } = e.frame;
  const direct = (side: 1 | -1) => ({ path: [tip, v(at.x - side * gap, at.y), at], at, side });
  if (n === undefined) return direct(leaderSide(e));
  const u = polar(v(0, 0), n, 1);
  const d = dot(sub(at, tip), u) < 0 ? mul(u, -1) : u;
  if (Math.abs(d.y) > 0.35) {
    const side = leaderSide(e);
    const t = (at.y - tip.y) / d.y;
    if (t < arrow * 1.5) return direct(side);
    const bend = add(tip, mul(d, t));
    const end = v(side > 0 ? Math.max(at.x, bend.x + gap) : Math.min(at.x, bend.x - gap), at.y);
    return { path: [tip, bend, end], at: end, side };
  }
  const side = d.x > 0 ? 1 : -1;
  const reach = Math.max((at.x - side * gap - tip.x) / d.x, arrow * 1.5);
  const p = add(tip, mul(d, reach));
  const x = side > 0 ? Math.max(at.x, p.x + gap) : Math.min(at.x, p.x - gap);
  // Drobna różnica wysokości dałaby tylko brzydki ząbek.
  if (Math.abs(p.y - at.y) < 0.35 * h && Math.abs(d.y) < 1e-6) return { path: [tip, v(x, p.y)], at: v(x, p.y), side };
  return { path: [tip, p, v(p.x, at.y), v(x, at.y)], at: v(x, at.y), side };
}

export function frameShape(e: Frame, s: Settings): LeaderShape {
  const u = paperUnit(s) * (e.size ?? 1);
  const h = s.dimText * u;
  const size = s.dimArrow * u;
  const { path, at, side } = route(e, h, size);
  const curves: Curve[] = [];
  const fills: Vec[][] = [];
  const extra: NonNullable<LeaderShape['extra']> = [];
  for (let i = 1; i < path.length; i++) if (dist(path[i - 1]!, path[i]!) > 0) curves.push(seg(path[i - 1]!, path[i]!));
  if (path.length) fills.push(...pointer(path[0]!, path[1]!, size, e.end));
  for (const tip of e.tips.slice(1)) { curves.push(seg(path[1] ?? at, tip)); fills.push(...pointer(tip, path[1] ?? at, size, e.end)); }

  const rows = e.frame.rows.map((r) => {
    let x = 2;
    const cells = [r.value, ...r.refs].map((t) => { const p = pieces(t); const width = Math.max(2, p.width + 0.9); const c = { ...p, x, w: width }; x += width; return c; });
    return { kind: r.kind, cells, width: x };
  });
  const wide = Math.max(...rows.map((r) => r.width));
  const left = side > 0 ? at.x : at.x - wide * h;
  const put = (x: number, y: number) => v(left + x * h, at.y + y * h);
  const write = (text: string, x: number, y: number, k = 1, ha: 'left' | 'center' = 'left') => extra.push({ type: 'text', p: put(x, y), text, h: h * k, rot: 0, ha, va: ha === 'center' ? 'middle' : 'base' });
  rows.forEach((r, i) => {
    const y = -2 * i;
    // Wspólny bok dwóch wierszy rysujemy raz, na długości szerszego.
    if (i === 0) curves.push(seg(put(0, 1), put(r.width, 1)));
    curves.push(seg(put(0, y - 1), put(Math.max(r.width, rows[i + 1]?.width ?? 0), y - 1)));
    for (const x of [0, ...r.cells.map((c) => c.x), r.width]) curves.push(seg(put(x, y - 1), put(x, y + 1)));
    const g = GEO[r.kind];
    const o = put(1, y);
    for (const c of g.curves) curves.push(c.t === 'seg' ? seg(add(o, mul(c.a, h)), add(o, mul(c.b, h))) : arc(add(o, mul(c.c, h)), c.r * h, c.a0, c.sweep));
    for (const f of g.fills ?? []) fills.push(f.map((p) => add(o, mul(p, h))));
    for (const c of r.cells) for (const p of c.list) {
      const x = c.x + (c.w - c.width) / 2 + p.x;
      if (!p.ring) { write(p.text, x, y - 0.5); continue; }
      curves.push(arc(put(x + 0.8, y), 0.65 * h, 0, TAU));
      write(p.text, x + 0.8, y, 0.75, 'center');
    }
  });
  const notes = e.text.trim() ? e.text.split('\n').reverse() : [];
  notes.forEach((t, i) => write(t, 0, 1.4 + i * 1.6));
  const [right, low, top] = [Math.max(wide, ...notes.map(textWidth)), 1 - 2 * rows.length, notes.length ? 0.8 + notes.length * 1.6 : 1];
  return { curves, fills, text: null, extra, quad: [put(0, low), put(right, low), put(right, top), put(0, top)] };
}

const TRIANGLE = 1.04;
const halfWidth = (text: string): number => Math.max(1, textWidth(text) / 2 + 0.4);
/** Odległość środka ramki z literą od jej brzegu w kierunku n. */
const edgeOf = (text: string, n: Vec): number => Math.min(halfWidth(text) / Math.max(Math.abs(n.x), 1e-9), 1 / Math.max(Math.abs(n.y), 1e-9));

export function datumShape(e: Datum, s: Settings): LeaderShape {
  const h = s.dimText * paperUnit(s) * (e.size ?? 1);
  const tip = e.tips[0]!;
  const n = polar(v(0, 0), e.datum.n ?? Math.PI / 2, 1);
  const t = mul(perp(n), 0.6 * h);
  const apex = add(tip, mul(n, TRIANGLE * h));
  const w = halfWidth(e.text) * h;
  const q = [v(-w, -h), v(w, -h), v(w, h), v(-w, h)].map((p) => add(e.at, p));
  const near = sub(e.at, mul(n, edgeOf(e.text, n) * h));
  return {
    curves: [seg(apex, near), ...q.map((p, i) => seg(p, q[(i + 1) % 4]!))], fills: [[add(tip, t), apex, sub(tip, t)]],
    text: { type: 'text', p: e.at, text: e.text, h, rot: 0, ha: 'center', va: 'middle' }, quad: q,
  };
}

/** Stawia bazę po wskazanej stronie krawędzi; ramka z literą leży na prostopadłej, co najmniej tak daleko, żeby się zmieściła. */
export function settleDatum<T extends Pick<LeaderEnt, 'tips' | 'text' | 'at' | 'size' | 'datum'>>(e: T, to: Vec, edge: Vec | null, s: Settings): T {
  const tip = e.tips[0]!;
  const n = edge ? normalAt(edge, sub(to, tip)) : dist(to, tip) > 0 ? angleOf(sub(to, tip)) : Math.PI / 2;
  const u = polar(v(0, 0), n, 1);
  const h = s.dimText * paperUnit(s) * (e.size ?? 1);
  const far = Math.max(dot(sub(to, tip), u), (TRIANGLE + 0.8 + edgeOf(e.text, u)) * h);
  return { ...e, at: add(tip, mul(u, far)), datum: { n } };
}

// ── Kierunek względem krawędzi ──────────────────────────────────────────────

/** Kierunek, w którym oznaczenie odchodzi od krawędzi; undefined = nie zależy od niej. */
export const normalOf = (e: LeaderEnt): number | undefined => (isMark(e) ? e.finish.n : isFrame(e) ? e.frame.n : isDatum(e) ? e.datum.n : undefined);
export function withNormal(e: LeaderEnt, n: number): LeaderEnt {
  if (isMark(e)) return { ...e, finish: { ...e.finish, n } };
  if (isFrame(e)) return { ...e, frame: { ...e.frame, n } };
  return isDatum(e) ? { ...e, datum: { n }, at: polar(e.tips[0]!, n, dist(e.at, e.tips[0]!)) } : e;
}

import { type BBox, emptyBox, union } from '../geometry/bbox';
import { type Curve, type Path, type Seg, curveBox, endOf, flattenPath, lengthOf, pointAt, seg, startOf, subCurve } from '../geometry/curves';
import type { Vec } from '../geometry/vec';
import { type Frame, dot3 } from './looks';
import type { ViewBreak, ViewEnt } from './types';

/**
 * Widok przerwany: fragment rzutu znika, a części zsuwają się na papierze. Są tu trzy układy: płaszczyzna rzutu (jednostki modelu),
 * papier bez przerwań i prawdziwy papier. Przerwania leżą między dwoma ostatnimi, więc reszta programu widzi zwykły rzut.
 */

/** Odstęp między częściami na papierze (mm). */
export const GAP = 3;
type Axis = 'x' | 'y';
interface Zone { readonly a: number; readonly b: number }

export interface BreakMap {
  readonly zones: Readonly<Record<Axis, readonly Zone[]>>;
  /** Z papieru bez przerwań na prawdziwy i z powrotem. */
  tear(p: Vec): Vec; mend(p: Vec): Vec;
  /** Czy punkt papieru bez przerwań leży w usuniętym fragmencie? */
  hides(p: Vec): boolean;
  /** O ile przesuwa się na danej osi to, co leży w miejscu s. */
  shift(axis: Axis, s: number): number;
}

const merged = (list: readonly Zone[]): Zone[] => [...list].sort((p, q) => p.a - q.a).reduce<Zone[]>((out, z) => {
  const last = out.at(-1);
  if (last && z.a <= last.b) out[out.length - 1] = { a: last.a, b: Math.max(last.b, z.b) }; else out.push(z);
  return out;
}, []);

/**
 * Przerwania w milimetrach papieru. Obie strony zsuwają się o tyle samo, więc środek rzutu zostaje na miejscu,
 * a rzuty w jednej osi i przekrój widziany z drugiej strony nadal stoją równo.
 */
export function breakMap(list: readonly ViewBreak[]): BreakMap {
  const zones = { x: merged(list.filter((z) => z.axis === 'x')), y: merged(list.filter((z) => z.axis === 'y')) };
  const gone = (axis: Axis, s: number) => zones[axis].reduce((n, z) => n + (z.b - z.a - GAP) * Math.min(1, Math.max(0, (s - z.a) / (z.b - z.a))), 0);
  const base = { x: gone('x', Infinity) / 2, y: gone('y', Infinity) / 2 };
  const back = (axis: Axis, t: number): number => {
    let cut = 0;
    for (const z of zones[axis]) {
      const from = z.a - cut;
      if (t <= from) break;
      if (t < from + GAP) return z.a + ((t - from) / GAP) * (z.b - z.a);
      cut += z.b - z.a - GAP;
    }
    return t + cut;
  };
  const shift = (axis: Axis, s: number) => base[axis] - gone(axis, s);
  return {
    zones, shift,
    tear: (p) => ({ x: p.x + shift('x', p.x), y: p.y + shift('y', p.y) }),
    mend: (p) => ({ x: back('x', p.x - base.x), y: back('y', p.y - base.y) }),
    hides: (p) => zones.x.some((z) => p.x > z.a && p.x < z.b) || zones.y.some((z) => p.y > z.a && p.y < z.b),
  };
}

// ── Linie przerwania ────────────────────────────────────────────────────────

export type Tear = 'wave' | 'zigzag';
/** Brzeg przerwania: prosta s = at, falująca między lo a hi. */
interface Edge { readonly axis: Axis; readonly at: number; readonly lo: number; readonly hi: number; readonly n: number; readonly amp: number }

const other = (axis: Axis): Axis => (axis === 'x' ? 'y' : 'x');
const wave = (e: Edge, c: number): number => (e.amp && c > e.lo && c < e.hi ? e.amp * Math.sin((Math.PI * e.n * (c - e.lo)) / (e.hi - e.lo)) : 0);
/** Ujemne po stronie mniejszych współrzędnych. */
const side = (e: Edge, p: Vec): number => p[e.axis] - e.at - wave(e, p[other(e.axis)]);
const on = (e: Edge, c: number, extra = 0): Vec => { const s = e.at + wave(e, c) + extra; return e.axis === 'x' ? { x: s, y: c } : { x: c, y: s }; };

/** Dokąd sięga obrys na prostej s = at. */
function reach(outline: readonly Curve[], axis: Axis, at: number): [number, number] | null {
  const c = other(axis);
  const hits: number[] = [];
  for (const k of outline) {
    const b = curveBox(k);
    const [lo, hi] = axis === 'x' ? [b.minX, b.maxX] : [b.minY, b.maxY];
    if (at < lo - 1e-9 || at > hi + 1e-9) continue;
    if (hi - lo < 1e-9) { hits.push(startOf(k)[c], endOf(k)[c]); continue; }
    const n = k.t === 'seg' ? 1 : 24;
    for (let i = 0; i < n; i++) {
      let [t0, t1] = [i / n, (i + 1) / n];
      const f = (t: number) => pointAt(k, t)[axis] - at;
      const [f0, f1] = [f(t0), f(t1)];
      if (f0 * f1 > 0) continue;
      for (let j = 0; j < 50; j++) { const m = (t0 + t1) / 2; if (f(m) * f0 > 0) t0 = m; else t1 = m; }
      hits.push(pointAt(k, (t0 + t1) / 2)[c]);
    }
  }
  return hits.length ? [Math.min(...hits), Math.max(...hits)] : null;
}

/** Miejsca, w których krzywa przecina brzeg. */
function crossings(e: Edge, c: Curve): number[] {
  const n = Math.min(400, Math.max(12, Math.ceil(lengthOf(c) / 1.5)));
  const f = (t: number) => side(e, pointAt(c, t));
  const out: number[] = [];
  // Próbka dokładnie na brzegu nie ma strony, więc przecięcie widać dopiero po następnej.
  let [from, last] = [0, f(0)];
  for (let i = 1; i <= n; i++) {
    const next = f(i / n);
    if (!next) continue;
    if (last * next < 0) {
      let [t0, t1] = [from, i / n];
      for (let j = 0; j < 48; j++) { const m = (t0 + t1) / 2; if (f(m) * last > 0) t0 = m; else t1 = m; }
      out.push((t0 + t1) / 2);
    }
    [from, last] = [i / n, next];
  }
  return out;
}

const moved = (c: Curve, d: Vec): Curve => { const m = (p: Vec) => ({ x: p.x + d.x, y: p.y + d.y }); return c.t === 'seg' ? seg(m(c.a), m(c.b)) : { ...c, c: m(c.c) }; };
interface Piece { readonly c: Curve; readonly d: Vec }

export interface Tearing {
  /** Linie przerwania na papierze, po dwie na każde przerwanie. */
  readonly edges: readonly (readonly Seg[])[];
  /** Krzywe i pola z papieru bez przerwań, ucięte i zsunięte. */
  curves(list: readonly Curve[]): Curve[];
  loops(list: readonly Path[]): Path[];
}

/** Ucina rzut na przerwaniach. outline to widoczne linie; od nich do nich biegnie linia przerwania. */
export function tearing(map: BreakMap, outline: readonly Curve[], style: Tear): Tearing {
  const box = outline.reduce((b, c) => union(b, curveBox(c)), emptyBox());
  /** room: ile rysunku zostaje obok brzegu; fala nie może sięgnąć do następnej krawędzi. */
  const edge = (axis: Axis, at: number, room: number): Edge => {
    const r = reach(outline, axis, at);
    if (!r) return { axis, at, lo: 0, hi: 0, n: 0, amp: 0 };
    const tall = r[1] - r[0];
    const n = Math.max(2, Math.round(tall / 7));
    return { axis, at, lo: r[0], hi: r[1], n, amp: style === 'wave' ? Math.max(0, Math.min(1.2, tall / (n * 4), room / 2)) : 0 };
  };
  const cuts = (['x', 'y'] as const).flatMap((axis) => map.zones[axis].map((z, i, all) => {
    const [lo, hi] = axis === 'x' ? [box.minX, box.maxX] : [box.minY, box.maxY];
    return { axis, a: edge(axis, z.a, z.a - (all[i - 1]?.b ?? lo)), b: edge(axis, z.b, (all[i + 1]?.a ?? hi) - z.b), by: z.b - z.a - GAP };
  }));
  const still: Vec = { x: map.shift('x', -Infinity), y: map.shift('y', -Infinity) };
  const back = (d: Vec, axis: Axis, by: number): Vec => (axis === 'x' ? { x: d.x - by, y: d.y } : { x: d.x, y: d.y - by });
  const split = (list: readonly Piece[], only?: Axis): Piece[] => cuts.filter((q) => !only || q.axis === only).reduce<readonly Piece[]>((all, { axis, a, b, by }) => all.flatMap((p): Piece[] => {
    const box = curveBox(p.c);
    const [lo, hi] = axis === 'x' ? [box.minX, box.maxX] : [box.minY, box.maxY];
    if (hi < a.at - a.amp) return [p];
    if (lo > b.at + b.amp) return [{ c: p.c, d: back(p.d, axis, by) }];
    if (lo > a.at + a.amp && hi < b.at - b.amp) return [];
    const at = [0, ...[...crossings(a, p.c), ...crossings(b, p.c)].sort((x, y) => x - y), 1];
    return at.slice(1).flatMap((t1, i): Piece[] => {
      const t0 = at[i]!;
      if (t1 - t0 < 1e-9) return [];
      const c = t0 === 0 && t1 === 1 ? p.c : subCurve(p.c, t0, t1);
      // Kawałek może dotykać brzegu w jednym punkcie, więc o stronie decyduje jego najdalsza próbka.
      const far = (e: Edge) => [0.25, 0.5, 0.75].map((t) => side(e, pointAt(c, t))).reduce((m, s) => (Math.abs(s) > Math.abs(m) ? s : m));
      return far(a) <= 1e-9 ? [{ c, d: p.d }] : far(b) >= -1e-9 ? [{ c, d: back(p.d, axis, by) }] : [];
    });
  }), list) as Piece[];
  const place = (list: readonly Piece[]) => list.map((p) => moved(p.c, { x: p.d.x + still.x, y: p.d.y + still.y }));

  const edges = cuts.flatMap(({ axis, a, b }) => [a, b].flatMap((e, k): Seg[][] => {
    if (!(e.hi > e.lo)) return [];
    const pts = style === 'wave' ? waveLine(e) : zigzag(e);
    const list = pts.slice(1).map((p, i) => ({ c: seg(pts[i]!, p) as Curve, d: { x: 0, y: 0 } }));
    // Linia sama stoi na brzegu swojego przerwania; tnie ją tylko przerwanie w drugą stronę.
    const own = map.shift(axis, k ? b.at : a.at) - still[axis];
    return [place(split(list, other(axis)).map((p) => ({ c: p.c, d: back(p.d, axis, -own) }))) as Seg[]];
  }));

  return {
    edges, curves: (list) => place(split(list.map((c) => ({ c, d: { x: 0, y: 0 } })))),
    loops: (list) => list.flatMap((l) => {
      let polys: { pts: Vec[]; d: Vec }[] = [{ pts: flattenPath({ ...l, closed: true }, 0.01), d: { x: 0, y: 0 } }];
      for (const { axis, a, b, by } of cuts) polys = polys.flatMap(({ pts, d }) => [{ pts: half(pts, a, -1), d }, { pts: half(pts, b, 1), d: back(d, axis, by) }].filter((p) => p.pts.length > 2));
      return polys.map(({ pts, d }): Path => ({ closed: true, pts: pts.map((p) => ({ x: p.x + d.x + still.x, y: p.y + d.y + still.y })) }));
    }),
  };
}

/** Część wielokąta po jednej stronie brzegu; nowy bok biegnie po fali. */
function half(pts: readonly Vec[], e: Edge, way: -1 | 1): Vec[] {
  const f = (p: Vec) => side(e, p) * way;
  const out: { p: Vec; cut: boolean }[] = [];
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    const [fp, fq] = [f(p), f(q)];
    if (fp >= 0) out.push({ p, cut: false });
    if ((fp >= 0) === (fq >= 0)) return;
    let [t0, t1] = [0, 1];
    const at = (t: number) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    for (let j = 0; j < 48; j++) { const m = (t0 + t1) / 2; if ((f(at(m)) >= 0) === (fp >= 0)) t0 = m; else t1 = m; }
    out.push({ p: at((t0 + t1) / 2), cut: true });
  });
  const c = other(e.axis);
  return out.flatMap(({ p, cut }, i) => {
    const q = out[(i + 1) % out.length]!;
    if (!e.amp || !cut || !q.cut) return [p];
    const n = Math.ceil(Math.abs(q.p[c] - p[c]) / 0.5);
    return [p, ...Array.from({ length: Math.max(0, n - 1) }, (_, k) => on(e, p[c] + ((q.p[c] - p[c]) * (k + 1)) / n))];
  });
}

const waveLine = (e: Edge): Vec[] => { const n = Math.max(12, Math.ceil((e.hi - e.lo) / 0.6)); return Array.from({ length: n + 1 }, (_, i) => on(e, e.lo + ((e.hi - e.lo) * i) / n)); };

/** Prosta wystająca za obrys, z zygzakiem co kilka centymetrów. */
function zigzag(e: Edge): Vec[] {
  const [lo, hi] = [e.lo - 2.5, e.hi + 2.5];
  const n = Math.max(1, Math.round((hi - lo) / 40));
  const out: Vec[] = [on(e, lo)];
  for (let i = 0; i < n; i++) {
    const m = lo + ((hi - lo) * (i + 0.5)) / n;
    out.push(on(e, m - 1.2), on(e, m - 0.6, 1.8), on(e, m + 0.6, -1.8), on(e, m + 1.2));
  }
  return [...out, on(e, hi)];
}

// ── Przerwania między rzutami ───────────────────────────────────────────────

/** Te same przerwania na rzucie patrzącym z innej strony. Zostają tylko te wzdłuż wspólnego kierunku. */
export function turnBreaks(from: Frame, to: Frame, list: readonly ViewBreak[]): ViewBreak[] {
  return list.flatMap((z): ViewBreak[] => {
    const u = z.axis === 'x' ? from.right : from.up;
    for (const [axis, w] of [['x', to.right], ['y', to.up]] as const) {
      const k = dot3(u, w);
      if (Math.abs(k) > 1 - 1e-6) return [k > 0 ? { ...z, axis } : { axis, a: -z.b, b: -z.a }];
    }
    return [];
  });
}

/** Lista z nowym przerwaniem; zachodzące na siebie łączą się w jedno. */
export function withBreak(list: readonly ViewBreak[], z: ViewBreak): ViewBreak[] {
  return (['x', 'y'] as const).flatMap((axis) => merged([...list, z].filter((q) => q.axis === axis)).map((q) => ({ axis, a: q.a, b: q.b })));
}

/** Przerwania, które mają sens: po obu stronach zostaje kawałek rzutu, a na papierze coś się skraca. */
export const working = (list: readonly ViewBreak[], body: BBox, k: number): ViewBreak[] => withoutEmpty(list).filter((z) => {
  const [lo, hi] = z.axis === 'x' ? [body.minX, body.maxX] : [body.minY, body.maxY];
  const slack = (hi - lo) * 1e-6;
  return z.a > lo + slack && z.b < hi - slack && (z.b - z.a) * k > GAP;
});
const withoutEmpty = (list: readonly ViewBreak[]): ViewBreak[] => (['x', 'y'] as const).flatMap((axis) => merged(list.filter((q) => q.axis === axis && q.b > q.a)).map((q) => ({ axis, a: q.a, b: q.b })));

/** Rzut z podanymi przerwaniami; pusta lista przywraca zwykły rzut. */
export function setBreaks(e: ViewEnt, list: readonly ViewBreak[]): ViewEnt {
  const { breaks: _, tear, ...rest } = e;
  return list.length ? { ...rest, breaks: list, ...(tear && { tear }) } : rest;
}

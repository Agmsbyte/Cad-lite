import type { Vec3 } from '../geometry/mat3d';
import { dot3 } from './looks';
import type { Feature, HolePattern } from './types';

/**
 * Szyk otworów. Jego ustawienia są zapisane przy otworze, od którego się zaczyna, a każda kopia wie, czyją jest kopią i na którym miejscu.
 * Cechy wędrują z bryłą przez wszystkie operacje, więc szyk przeżywa obrót, odbicie i łączenie brył bez osobnej pamięci.
 */

const plus = (a: Vec3, b: Vec3, k = 1): Vec3 => ({ x: a.x + b.x * k, y: a.y + b.y * k, z: a.z + b.z * k });
const FULL = 2 * Math.PI;

/** Miejsce szyku; (0, 0) to otwór źródłowy. */
export interface Place { readonly i: number; readonly j: number; readonly p: Vec3; /** Kierunek długości kieszeni; na okręgu obraca się razem z miejscem. */ readonly u?: Vec3 }

/** Kąt między sąsiednimi otworami. Pełny okrąg dzieli się na tyle części, ile jest otworów, a niepełny ma otwór na obu końcach. */
export const stepOf = (p: Extract<HolePattern, { kind: 'ring' }>): number => (Math.abs(Math.abs(p.sweep) - FULL) < 1e-9 ? p.sweep / p.n : p.sweep / Math.max(1, p.n - 1));

/** Miejsca szyku bez tych, z których otwór usunięto. all podaje także te puste. */
export function places(f: Feature, all = false): Place[] {
  const { pattern: s } = f;
  const u = f.slot && { u: f.slot.u };
  if (!s) return [{ i: 0, j: 0, p: f.at, ...u }];
  const list: Place[] = [];
  if (s.kind === 'grid') for (let j = 0; j < s.nv; j++) for (let i = 0; i < s.nu; i++) list.push({ i, j, p: plus(plus(f.at, s.u, i), s.v, j), ...u });
  else {
    // Ramię w poprzek osi otworu: środek mógł zostać wskazany na innej głębokości.
    const w = plus(f.at, s.c, -1);
    const deep = dot3(w, f.dir);
    const r = plus(w, f.dir, -deep);
    const o = plus(s.c, f.dir, deep);
    for (let i = 0; i < s.n; i++) { const a = stepOf(s) * i; list.push({ i, j: 0, ...(f.slot && { u: spun(f.slot.u, r, s.t, a) }), p: i ? plus(plus(o, r, Math.cos(a)), s.t, Math.sin(a)) : f.at }); }
  }
  return all ? list : list.filter((q) => !s.skip?.some(([i, j]) => i === q.i && j === q.j));
}

/** Wektor obrócony o kąt a wokół osi, dla której t jest styczną na końcu ramienia r. */
function spun(w: Vec3, r: Vec3, t: Vec3, a: number): Vec3 {
  const n = { x: r.y * t.z - r.z * t.y, y: r.z * t.x - r.x * t.z, z: r.x * t.y - r.y * t.x };
  const l = Math.hypot(n.x, n.y, n.z) || 1;
  const side = { x: (n.y * w.z - n.z * w.y) / l, y: (n.z * w.x - n.x * w.z) / l, z: (n.x * w.y - n.y * w.x) / l };
  return plus({ x: w.x * Math.cos(a), y: w.y * Math.cos(a), z: w.z * Math.cos(a) }, side, Math.sin(a));
}

/** Szyk, do którego należy otwór: otwór źródłowy i wszystkie otwory, razem z nim. */
export function setOf(list: readonly Feature[], id: number): { source: Feature; members: Feature[] } | null {
  const f = list.find((x) => x.id === id);
  const source = f?.pattern ? f : f?.copy && list.find((x) => x.id === f.copy!.of);
  if (!source?.pattern) return null;
  return { source, members: [source, ...list.filter((x) => x.copy?.of === source.id)] };
}

/** Otwór bez śladu szyku. */
export const loose = (f: Feature): Feature => { const { pattern: _, copy: _c, ...rest } = f; return rest; };
const skipped = (f: Feature, gone: readonly Feature[]): Feature => ({ ...f, pattern: { ...f.pattern!, skip: [...(f.pattern!.skip ?? []), ...gone.map((g): [number, number] => [g.copy!.i, g.copy!.j])] } });

/** Szyki po przesunięciu otworów ids o d; same położenia się tu nie zmieniają. Cały szyk zostaje szykiem, pojedyncza kopia z niego wychodzi. */
export function retie(list: readonly Feature[], ids: readonly number[], d: Vec3): Feature[] {
  return resolve(list, ids, (f) => (f.pattern?.kind === 'ring' ? { ...f, pattern: { ...f.pattern, c: plus(f.pattern.c, d) } } : f));
}
/** Szyki po usunięciu otworów ids: po kopii zostaje puste miejsce, a bez otworu źródłowego szyku już nie ma. */
export const untie = (list: readonly Feature[], ids: readonly number[]): Feature[] => resolve(list, ids, (f) => f);

function resolve(list: readonly Feature[], ids: readonly number[], whole: (source: Feature) => Feature): Feature[] {
  const next = new Map(list.map((f) => [f.id, f]));
  for (const f of list) {
    if (!f.pattern) continue;
    const { members } = setOf(list, f.id!)!;
    const touched = members.filter((x) => ids.includes(x.id!));
    if (!touched.length) continue;
    if (touched.length === members.length) next.set(f.id, whole(f));
    else if (touched.includes(f)) for (const x of members) next.set(x.id, loose(x));
    else { next.set(f.id, skipped(f, touched)); for (const x of touched) next.set(x.id, loose(x)); }
  }
  return list.map((f) => next.get(f.id)!);
}

/** Krótki opis szyku do listy, np. „4 × 3 co 25 × 20 mm”. */
export function patternText(s: HolePattern, units: string, number: (n: number) => string): string {
  const long = (w: Vec3) => number(Math.hypot(w.x, w.y, w.z));
  if (s.kind === 'ring') return `${s.n} po okręgu Ø${number(Math.hypot(s.t.x, s.t.y, s.t.z) * 2)} ${units}`;
  return `${s.nu} × ${s.nv} co ${[...(s.nu > 1 ? [long(s.u)] : []), ...(s.nv > 1 ? [long(s.v)] : [])].join(' × ')} ${units}`;
}

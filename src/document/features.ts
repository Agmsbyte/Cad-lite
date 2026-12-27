import { dot3 } from './looks';
import { type Mat3D, type Vec3, apply3, det3, invert3 } from '../geometry/mat3d';
import type { Vec } from '../geometry/vec';
import { type Loop, isOval } from '../kernel/protocol';
import { acrossOf, describeBoss, describePocket, spanOf } from './pocket';
import type { Feature, Slot } from './types';

/** Otwór lub gwint razem z bryłą przesuniętą, obróconą albo przeskalowaną przez m. */
export function moveFeature(f: Feature, m: Mat3D): Feature {
  const o = apply3(m, 0, 0, 0);
  const d = apply3(m, f.dir.x, f.dir.y, f.dir.z);
  const k = Math.hypot(d.x - o.x, d.y - o.y, d.z - o.z);
  const way = (w: Vec3): Vec3 => { const p = apply3(m, w.x, w.y, w.z); return { x: p.x - o.x + 0, y: p.y - o.y + 0, z: p.z - o.z + 0 }; };
  const { pattern: s } = f;
  return {
    ...f, at: apply3(m, f.at.x, f.at.y, f.at.z), dir: { x: (d.x - o.x) / k + 0, y: (d.y - o.y) / k + 0, z: (d.z - o.z) / k + 0 }, d: f.d * k, depth: f.depth === null ? null : f.depth * k,
    ...(f.reach !== undefined && { reach: f.reach * k }), ...(f.lead !== undefined && { lead: f.lead * k }), ...(f.walls && { walls: f.walls.map(([a, b]) => [a * k, b * k] as const) }),
    ...(f.thread && { thread: { ...f.thread, d: f.thread.d * k, core: f.thread.core * k, length: f.thread.length === null ? null : f.thread.length * k } }),
    ...(f.head && { head: { ...f.head, d: f.head.d * k, depth: f.head.depth * k } }),
    ...(f.slot && { slot: { ...f.slot, u: { x: way(f.slot.u).x / k, y: way(f.slot.u).y / k, z: way(f.slot.u).z / k }, length: f.slot.length * k, r: f.slot.r * k, ...(f.slot.rib && { rib: { ...f.slot.rib, h: [f.slot.rib.h[0] * k, f.slot.rib.h[1] * k] as const, ...(f.slot.rib.lap && { lap: [f.slot.rib.lap[0] * k, f.slot.rib.lap[1] * k] as const }) } }), ...(f.slot.bore !== undefined && { bore: f.slot.bore * k }), ...(f.slot.loops && { loops: scaledLoops(f.slot.loops, k, det3(m) < 0) }) } }),
    ...(s && { pattern: s.kind === 'grid' ? { ...s, u: way(s.u), v: way(s.v) } : { ...s, c: apply3(m, s.c.x, s.c.y, s.c.z), t: way(s.t) } }),
  };
}
/** Kształt kieszeni w innej skali. Odbicie bryły odwraca szerokość, a razem z nią kierunek łuków. */
function scaledLoops(loops: readonly Loop[], k: number, flip: boolean): readonly Loop[] {
  if (!flip && Math.abs(k - 1) < 1e-12) return loops;
  const s = flip ? -1 : 1;
  const at = (p: Vec): Vec => ({ x: p.x * k + 0, y: p.y * k * s + 0 });
  return loops.map((l): Loop => (isOval(l) ? { c: at(l.c), major: at(l.major), ratio: l.ratio } : { ...l, pts: l.pts.map((p) => ({ ...at(p), ...(p.bulge && { bulge: p.bulge * s }) })) }));
}
/** Czy to ten sam kształt, z dokładnością do zaokrągleń? */
function sameLoops(a: readonly Loop[] | undefined, b: readonly Loop[] | undefined, size: number): boolean {
  if (a === b || !a || !b) return a === b;
  const near = (p: Vec, q: Vec) => Math.hypot(p.x - q.x, p.y - q.y) < size * 1e-6;
  return a.length === b.length && a.every((l, i) => {
    const o = b[i]!;
    if (isOval(l) || isOval(o)) return isOval(l) && isOval(o) && near(l.c, o.c) && near(l.major, o.major) && Math.abs(l.ratio - o.ratio) < 1e-6;
    return l.pts.length === o.pts.length && l.pts.every((p, j) => near(p, o.pts[j]!) && Math.abs((p.bulge ?? 0) - (o.pts[j]!.bulge ?? 0)) < 1e-6);
  });
}
export const localFeature = (f: Feature, m: Mat3D): Feature => moveFeature(f, invert3(m));

/** Cechy z niepowtarzalnymi numerami. Gdy wszystkie je mają, zwraca tę samą listę. */
export function withIds(list: readonly Feature[]): readonly Feature[] {
  const used = new Set<number>();
  const own = list.map((f) => { if (f.id === undefined || used.has(f.id)) return false; used.add(f.id); return true; });
  if (own.every(Boolean)) return list;
  let next = Math.max(0, ...used);
  return list.map((f, i) => (own[i] ? f : { ...f, id: ++next }));
}

/** Cechy kilku brył razem. Numery, które się powtarzają, zmieniają się w następnych bryłach, a kopie z szyków idą za swoim otworem. */
export function joinFeatures(lists: readonly (readonly Feature[])[]): Feature[] {
  const used = new Set<number>();
  let next = Math.max(0, ...lists.flat().map((f) => f.id ?? 0));
  return lists.flatMap((l) => {
    const now = new Map<number, number>();
    const list = withIds(l).map((f) => { const id = used.has(f.id!) ? ++next : f.id!; now.set(f.id!, id); return { ...f, id }; });
    for (const f of list) used.add(f.id);
    return list.map((f) => (f.copy ? { ...f, copy: { ...f.copy, of: now.get(f.copy.of) ?? -1 } } : f));
  });
}

/** Czy otwór ma już dokładnie taki kształt? Wtedy zmienia się najwyżej jego gwint. */
export function sameBore(f: Feature, s: Pick<Feature, 'd' | 'depth' | 'flat' | 'head'> & { readonly slot?: Omit<Slot, 'u'> }): boolean {
  const near = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a));
  if (!near(f.d, s.d) || (f.depth === null) !== (s.depth === null) || (f.depth !== null && (!near(f.depth, s.depth!) || !!f.flat !== !!s.flat))) return false;
  if (f.slot || s.slot) return !!f.slot && !!s.slot && f.slot.use === s.slot.use && Math.abs((f.slot.draft ?? 0) - (s.slot.draft ?? 0)) < 1e-9 && !f.slot.rib === !s.slot.rib && [0, 1].every((i) => near(f.slot!.rib?.h[i] ?? 0, s.slot!.rib?.h[i] ?? 0)) && sameLoops(f.slot.loops, s.slot.loops, Math.max(f.d, f.slot.length)) && near(f.slot.length, s.slot.length) && Math.abs(f.slot.r - s.slot.r) < 1e-6 * Math.max(1, f.d);
  return !f.head || !s.head ? !f.head && !s.head : f.head.kind === s.head.kind && near(f.head.d, s.head.d) && near(f.head.depth, s.head.depth);
}

/** Opis według ISO 15786: gwint×długość/wiertło×głębokość, a pogłębienie po kresce. Zawsze w milimetrach. */
export function describeHole(f: Feature, mm: number, separator: string): string {
  const n = (x: number) => String(Number((x * mm).toFixed(2))).replace('.', separator);
  if (f.kind === 'pocket') return describePocket(f, n);
  if (f.kind === 'boss') return describeBoss(f, n);
  const deep = (x: number | null) => (x === null ? '' : `×${n(x)}`);
  const { thread: t, head: h } = f;
  if (f.kind === 'stud') return t ? `${t.name}${deep(t.length)}` : `Ø${n(f.d)}`;
  // Pod pogłębieniem walcowym gwint liczy się od jego dna, a otwór od powierzchni, więc trzeba podać oba.
  const under = h?.kind === 'bore' && t && t.length === null && f.depth !== null ? f.depth - h.depth : null;
  if (under !== null) return `${t!.name}${deep(under)}/Ø${n(f.d)}${deep(f.depth)}/Ø${n(h!.d)}×${n(h!.depth)}`;
  const main = !t ? `Ø${n(f.d)}${deep(f.depth)}` : t.length === null ? `${t.name}${deep(f.depth)}` : `${t.name}${deep(t.length)}/Ø${n(f.d)}${deep(f.depth)}`;
  return `${main}${h ? `/Ø${n(h.d)}×${h.kind === 'bore' ? n(h.depth) : '90°'}` : ''}`;
}

/** Punkt na osi w odległości t od wejścia. */
export const along = (f: Feature, t: number): Vec3 => ({ x: f.at.x + f.dir.x * t, y: f.at.y + f.dir.y * t, z: f.at.z + f.dir.z * t });

/** Czy płaszczyzna o normalnej back na wysokości level przechodzi przez otwór, gwint albo kieszeń? */
export function crosses(f: Feature, back: Vec3, level: number): boolean {
  const end = Math.max(f.reach ?? 0, f.depth ?? 0, ...(f.walls ?? []).map((w) => w[1]));
  const at = dot3(f.at, back) - level;
  const slope = dot3(f.dir, back);
  // Płaszczyzna wzdłuż osi trafia w otwór także obok niej, a w poprzek tylko między jego końcami.
  const tilt = Math.sqrt(Math.max(0, 1 - slope ** 2));
  const r = Math.max(f.d, f.thread?.d ?? 0, f.head?.d ?? 0) / 2;
  const [lo, hi] = f.slot ? spanOf(f, dot3(f.slot.u, back), dot3(acrossOf(f), back)) : [-r * tilt, r * tilt];
  return Math.min(at, at + slope * end) + lo < 1e-9 && Math.max(at, at + slope * end) + hi > -1e-9;
}

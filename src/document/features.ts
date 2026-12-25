import { dot3 } from './looks';
import { type Mat3D, type Vec3, apply3, invert3 } from '../geometry/mat3d';
import { describePocket } from './pocket';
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
    ...(f.slot && { slot: { ...f.slot, u: { x: way(f.slot.u).x / k, y: way(f.slot.u).y / k, z: way(f.slot.u).z / k }, length: f.slot.length * k, r: f.slot.r * k, ...(f.slot.bore !== undefined && { bore: f.slot.bore * k }) } }),
    ...(s && { pattern: s.kind === 'grid' ? { ...s, u: way(s.u), v: way(s.v) } : { ...s, c: apply3(m, s.c.x, s.c.y, s.c.z), t: way(s.t) } }),
  };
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
  if (f.slot || s.slot) return !!f.slot && !!s.slot && f.slot.use === s.slot.use && near(f.slot.length, s.slot.length) && Math.abs(f.slot.r - s.slot.r) < 1e-6 * Math.max(1, f.d);
  return !f.head || !s.head ? !f.head && !s.head : f.head.kind === s.head.kind && near(f.head.d, s.head.d) && near(f.head.depth, s.head.depth);
}

/** Opis według ISO 15786: gwint×długość/wiertło×głębokość, a pogłębienie po kresce. Zawsze w milimetrach. */
export function describeHole(f: Feature, mm: number, separator: string): string {
  const n = (x: number) => String(Number((x * mm).toFixed(2))).replace('.', separator);
  if (f.kind === 'pocket') return describePocket(f, n);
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
  const long = f.slot ? Math.abs(dot3(f.slot.u, back)) : 0;
  const slack = f.slot ? (f.slot.length / 2 - f.slot.r) * long + (f.d / 2 - f.slot.r) * Math.sqrt(Math.max(0, tilt ** 2 - long ** 2)) + f.slot.r * tilt : (Math.max(f.d, f.thread?.d ?? 0, f.head?.d ?? 0) / 2) * tilt;
  return Math.min(at, at + slope * end) < slack + 1e-9 && Math.max(at, at + slope * end) > -slack - 1e-9;
}

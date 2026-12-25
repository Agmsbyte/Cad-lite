import { type Mat3D, type Vec3, apply3, invert3 } from '../geometry/mat3d';
import type { Feature } from './types';

/** Otwór lub gwint razem z bryłą przesuniętą, obróconą albo przeskalowaną przez m. */
export function moveFeature(f: Feature, m: Mat3D): Feature {
  const o = apply3(m, 0, 0, 0);
  const d = apply3(m, f.dir.x, f.dir.y, f.dir.z);
  const k = Math.hypot(d.x - o.x, d.y - o.y, d.z - o.z);
  return {
    ...f, at: apply3(m, f.at.x, f.at.y, f.at.z), dir: { x: (d.x - o.x) / k + 0, y: (d.y - o.y) / k + 0, z: (d.z - o.z) / k + 0 }, d: f.d * k, depth: f.depth === null ? null : f.depth * k,
    ...(f.reach !== undefined && { reach: f.reach * k }), ...(f.lead !== undefined && { lead: f.lead * k }),
    ...(f.thread && { thread: { ...f.thread, d: f.thread.d * k, core: f.thread.core * k, length: f.thread.length === null ? null : f.thread.length * k } }),
    ...(f.head && { head: { ...f.head, d: f.head.d * k, depth: f.head.depth * k } }),
  };
}
export const localFeature = (f: Feature, m: Mat3D): Feature => moveFeature(f, invert3(m));

/** Opis według ISO 15786: gwint×długość/wiertło×głębokość, a pogłębienie po kresce. Zawsze w milimetrach. */
export function describeHole(f: Feature, mm: number, separator: string): string {
  const n = (x: number) => String(Number((x * mm).toFixed(2))).replace('.', separator);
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

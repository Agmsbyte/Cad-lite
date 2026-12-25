import { type Mat, det, scaleOf } from './mat';
import type { Vec } from './vec';

export interface Vec3 extends Vec { readonly z: number }
/** Przekształcenie w przestrzeni: kolejno kolumny osi x, y, z i przesunięcie. */
export type Mat3D = readonly [number, number, number, number, number, number, number, number, number, number, number, number];

export const I3: Mat3D = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

export const apply3 = (m: Mat3D, x: number, y: number, z: number): Vec3 => ({
  x: m[0] * x + m[3] * y + m[6] * z + m[9],
  y: m[1] * x + m[4] * y + m[7] * z + m[10],
  z: m[2] * x + m[5] * y + m[8] * z + m[11],
});

/** Złożenie: najpierw n, potem m. */
export function mul3(m: Mat3D, n: Mat3D): Mat3D {
  const col = (i: number, w: number): [number, number, number] => {
    const p = apply3(m, n[i]!, n[i + 1]!, n[i + 2]!);
    return w ? [p.x, p.y, p.z] : [p.x - m[9], p.y - m[10], p.z - m[11]];
  };
  return [...col(0, 0), ...col(3, 0), ...col(6, 0), ...col(9, 1)];
}

/** Przekształcenie płaskie w przestrzeni. Wysokość skaluje się razem z rysunkiem, a lustro jej nie odwraca. */
export const lift = (m: Mat): Mat3D => [m.a, m.b, 0, m.c, m.d, 0, 0, 0, scaleOf(m) || Math.sqrt(Math.abs(det(m))), m.e, m.f, 0];
export const shift3 = (x: number, y: number, z: number): Mat3D => [1, 0, 0, 0, 1, 0, 0, 0, 1, x, y, z];
export const scale3 = (k: number): Mat3D => [k, 0, 0, 0, k, 0, 0, 0, k, 0, 0, 0];

export const det3 = (m: Mat3D): number =>
  m[0] * (m[4] * m[8] - m[5] * m[7]) - m[3] * (m[1] * m[8] - m[2] * m[7]) + m[6] * (m[1] * m[5] - m[2] * m[4]);

/** Przekształcenie odwrotne. */
export function invert3(m: Mat3D): Mat3D {
  const d = det3(m);
  const c = (a: number, b: number, e: number, f: number) => (m[a]! * m[b]! - m[e]! * m[f]!) / d;
  const r: Mat3D = [c(4, 8, 5, 7), c(2, 7, 1, 8), c(1, 5, 2, 4), c(5, 6, 3, 8), c(0, 8, 2, 6), c(2, 3, 0, 5), c(3, 7, 4, 6), c(1, 6, 0, 7), c(0, 4, 1, 3), 0, 0, 0];
  const t = apply3(r, m[9], m[10], m[11]);
  return [r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], -t.x, -t.y, -t.z];
}

/** Czy zachowuje kształt (obrót, przesunięcie, lustro, jednakowa skala)? */
export function isSimilarity3(m: Mat3D): boolean {
  const c = [0, 3, 6].map((i) => [m[i]!, m[i + 1]!, m[i + 2]!] as const);
  const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const k = dot(c[0]!, c[0]!);
  return k > 0 && [dot(c[1]!, c[1]!) - k, dot(c[2]!, c[2]!) - k, dot(c[0]!, c[1]!), dot(c[0]!, c[2]!), dot(c[1]!, c[2]!)].every((x) => Math.abs(x) < 1e-9 * k);
}

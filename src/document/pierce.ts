import { type Vec3, apply3, invert3 } from '../geometry/mat3d';
import type { SolidEnt } from './types';

/** Odległość wzdłuż d, w jakiej promień z o pierwszy raz trafia w bryłę; null = mija ją. */
export function firstHit(e: SolidEnt, o: Vec3, d: Vec3): number | null {
  const back = invert3(e.m);
  const p = apply3(back, o.x, o.y, o.z);
  const q = apply3(back, o.x + d.x, o.y + d.y, o.z + d.z);
  // Kierunek po przekształceniu nie jest jednostkowy i tak ma być: wtedy t nadal mierzy odległość w rysunku.
  const u = { x: q.x - p.x, y: q.y - p.y, z: q.z - p.z };
  const { pos, idx } = e.shape;
  let best: number | null = null;
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i]! * 3, idx[i + 1]! * 3, idx[i + 2]! * 3];
    const [ax, ay, az] = [pos[a]!, pos[a + 1]!, pos[a + 2]!];
    const [e1x, e1y, e1z] = [pos[b]! - ax, pos[b + 1]! - ay, pos[b + 2]! - az];
    const [e2x, e2y, e2z] = [pos[c]! - ax, pos[c + 1]! - ay, pos[c + 2]! - az];
    const [hx, hy, hz] = [u.y * e2z - u.z * e2y, u.z * e2x - u.x * e2z, u.x * e2y - u.y * e2x];
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (det === 0) continue;
    const [sx, sy, sz] = [p.x - ax, p.y - ay, p.z - az];
    const v = (sx * hx + sy * hy + sz * hz) / det;
    if (v < -1e-9 || v > 1 + 1e-9) continue;
    const [qx, qy, qz] = [sy * e1z - sz * e1y, sz * e1x - sx * e1z, sx * e1y - sy * e1x];
    const w = (u.x * qx + u.y * qy + u.z * qz) / det;
    if (w < -1e-9 || v + w > 1 + 1e-9) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) / det;
    if (Number.isFinite(t) && (best === null || t < best)) best = t;
  }
  return best;
}

import { type BBox } from '../geometry/bbox';
import { type Curve, arc, arcFrom3, circle, endOf, pointAt, seg, startOf } from '../geometry/curves';
import { type Mat3D, apply3, det3 } from '../geometry/mat3d';
import { type Vec, angleOf, dist, normAngle, sub, v } from '../geometry/vec';
import type { Shape, SolidEnt } from './types';

export interface Box3 extends BBox { minZ: number; maxZ: number }

const boxes = new WeakMap<SolidEnt, Box3>();
const views = new WeakMap<SolidEnt, Curve[]>();

/** Prostopadłościan otaczający bryłę w układzie rysunku. */
export function box3(e: SolidEnt): Box3 {
  const known = boxes.get(e);
  if (known) return known;
  const b: Box3 = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  const { pos } = e.shape;
  for (let i = 0; i < pos.length; i += 3) {
    const p = apply3(e.m, pos[i]!, pos[i + 1]!, pos[i + 2]!);
    b.minX = Math.min(b.minX, p.x); b.maxX = Math.max(b.maxX, p.x);
    b.minY = Math.min(b.minY, p.y); b.maxY = Math.max(b.maxY, p.y);
    b.minZ = Math.min(b.minZ, p.z); b.maxZ = Math.max(b.maxZ, p.z);
  }
  boxes.set(e, b);
  return b;
}

/** Objętość i pole powierzchni: dokładne z silnika albo policzone z siatki. */
export function solidSize(e: SolidEnt): { volume: number; area: number } {
  const k = Math.abs(det3(e.m));
  const own = e.shape.volume !== undefined && e.shape.area !== undefined ? { volume: e.shape.volume, area: e.shape.area } : meshSize(e.shape);
  return { volume: own.volume * k, area: own.area * Math.cbrt(k) ** 2 };
}

export function meshSize({ pos, idx }: Shape): { volume: number; area: number } {
  let volume = 0;
  let area = 0;
  const o = [pos[0] ?? 0, pos[1] ?? 0, pos[2] ?? 0] as const;
  const at = (i: number) => [pos[i * 3]! - o[0], pos[i * 3 + 1]! - o[1], pos[i * 3 + 2]! - o[2]] as const;
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [at(idx[i]!), at(idx[i + 1]!), at(idx[i + 2]!)];
    const [u, w] = [[b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const, [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const];
    const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]] as const;
    volume += (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6;
    area += Math.hypot(...n) / 2;
  }
  return { volume: Math.abs(volume), area };
}

/**
 * Bryła widziana z góry: krawędzie i linie, w których powierzchnia odwraca się od patrzącego.
 * Krawędzie leżące nad sobą są jedną linią, a poziome okręgi pozostają okręgami, więc można do nich przyciągać i je wymiarować.
 */
export function topCurves(e: SolidEnt): Curve[] {
  const known = views.get(e);
  if (known) return known;
  const { pos, idx, edges } = e.shape;
  const box = box3(e);
  const cell = Math.max(box.maxX - box.minX, box.maxY - box.minY, 1e-9) * 1e-6;
  const seen = new Set<string>();
  const out: Curve[] = [];
  const key = (p: Vec) => `${Math.round(p.x / cell)},${Math.round(p.y / cell)}`;
  const add = (c: Curve) => {
    const [a, b] = [key(startOf(c)), key(endOf(c))];
    if (c.t === 'seg' && a === b) return;
    const id = `${a < b ? `${a}/${b}` : `${b}/${a}`}/${c.t === 'seg' ? '' : key(pointAt(c, 0.5))}`;
    if (!seen.has(id)) { seen.add(id); out.push(c); }
  };
  for (const line of edges) {
    const pts = Array.from({ length: line.length / 3 }, (_, i) => apply3(e.m, line[i * 3]!, line[i * 3 + 1]!, line[i * 3 + 2]!));
    const round = asArc(pts, cell);
    if (round) add(round); else for (let i = 1; i < pts.length; i++) add(seg(v(pts[i - 1]!.x, pts[i - 1]!.y), v(pts[i]!.x, pts[i]!.y)));
  }

  // Krawędź siatki między trójkątem widocznym z góry a niewidocznym należy do zarysu (np. leżący walec).
  const flat = new Float64Array((pos.length / 3) * 2);
  const high = new Float64Array(pos.length / 3);
  for (let i = 0; i < high.length; i++) { const p = apply3(e.m, pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!); flat[i * 2] = p.x; flat[i * 2 + 1] = p.y; high[i] = p.z; }
  const flip = det3(e.m) < 0 ? -1 : 1;
  const sides = new Map<number, boolean>();
  const n = high.length;
  for (let i = 0; i < idx.length; i += 3) {
    const t = [idx[i]!, idx[i + 1]!, idx[i + 2]!] as const;
    const [ax, ay, bx, by, cx, cy] = [flat[t[0] * 2]!, flat[t[0] * 2 + 1]!, flat[t[1] * 2]!, flat[t[1] * 2 + 1]!, flat[t[2] * 2]!, flat[t[2] * 2 + 1]!];
    const nz = ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax)) * flip;
    const rise = Math.max(Math.abs(high[t[1]]! - high[t[0]]!), Math.abs(high[t[2]]! - high[t[0]]!), Math.hypot(bx - ax, by - ay), Math.hypot(cx - ax, cy - ay));
    const up = nz > 1e-6 * rise * rise;
    for (const [p, q] of [[t[0], t[1]], [t[1], t[2]], [t[2], t[0]]] as const) {
      const id = Math.min(p, q) * n + Math.max(p, q);
      const other = sides.get(id);
      if (other === undefined) sides.set(id, up);
      else if (other !== up) add(seg(v(flat[p * 2]!, flat[p * 2 + 1]!), v(flat[q * 2]!, flat[q * 2 + 1]!)));
    }
  }
  views.set(e, out);
  return out;
}

/** Rozpoznaje poziomy okrąg lub łuk w łamanej z silnika. */
function asArc(pts: readonly { x: number; y: number; z: number }[], tol: number): Curve | null {
  if (pts.length < 6 || pts.some((p) => Math.abs(p.z - pts[0]!.z) > tol)) return null;
  const closed = dist(pts[0]!, pts[pts.length - 1]!) < tol;
  const n = pts.length;
  const found = arcFrom3(pts[0]!, pts[Math.floor(n / 3)]!, pts[Math.floor((2 * n) / 3)]!);
  if (!found || pts.some((p) => Math.abs(dist(p, found.c) - found.r) > tol)) return null;
  if (closed) return circle(found.c, found.r);
  const [a0, a1] = [angleOf(sub(pts[0]!, found.c)), angleOf(sub(pts[n - 1]!, found.c))];
  return arc(found.c, found.r, a0, found.sweep > 0 ? normAngle(a1 - a0) : -normAngle(a0 - a1));
}

export const withMatrix = (e: SolidEnt, m: Mat3D): SolidEnt => ({ ...e, m });

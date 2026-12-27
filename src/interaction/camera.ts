import { faceOf } from '../document/faces';
import { type Box3, box3 } from '../document/solid';
import type { SolidEnt } from '../document/types';
import { type Mat3D, type Vec3, apply3 } from '../geometry/mat3d';
import { type Vec, DEG } from '../geometry/vec';

export type Look = 'top' | 'front' | 'right' | 'iso';
/** Promień od patrzącego w głąb rysunku. */
export interface Ray { readonly o: Vec3; readonly d: Vec3 }

const LOOKS: Record<Look, [number, number]> = { top: [0, 90], front: [0, 0], right: [90, 0], iso: [45, Math.atan(Math.SQRT1_2) / DEG] };

/** Kamera 3D w rzucie równoległym: długości na ekranie nie zależą od odległości, jak w rysunku technicznym. */
export class Camera {
  /** Obrót wokół pionu i wysokość patrzenia nad poziomem, w radianach. */
  turn = 45 * DEG;
  tilt = LOOKS.iso[1] * DEG;
  target: Vec3 = { x: 0, y: 0, z: 0 };
  /** Piksele CSS na jednostkę rysunku. */
  scale = 1;
  width = 800;
  height = 600;

  /** Osie ekranu w układzie rysunku: w prawo, w górę i do patrzącego. */
  axes(): { right: Vec3; up: Vec3; back: Vec3 } {
    const [c, s, ct, st] = [Math.cos(this.turn), Math.sin(this.turn), Math.cos(this.tilt), Math.sin(this.tilt)];
    return { right: { x: c, y: s, z: 0 }, up: { x: -s * st, y: c * st, z: ct }, back: { x: s * ct, y: -c * ct, z: st } };
  }

  /** depth rośnie w stronę patrzącego. */
  toScreen(p: Vec3): Vec & { depth: number } {
    const { right, up, back } = this.axes();
    const r = { x: p.x - this.target.x, y: p.y - this.target.y, z: p.z - this.target.z };
    return { x: this.width / 2 + dot(r, right) * this.scale, y: this.height / 2 - dot(r, up) * this.scale, depth: dot(r, back) };
  }

  ray(s: Vec): Ray {
    const { right, up, back } = this.axes();
    const [a, b] = [(s.x - this.width / 2) / this.scale, (this.height / 2 - s.y) / this.scale];
    const at = (k: 'x' | 'y' | 'z') => this.target[k] + right[k] * a + up[k] * b;
    return { o: { x: at('x'), y: at('y'), z: at('z') }, d: { x: -back.x, y: -back.y, z: -back.z } };
  }

  orbit(dx: number, dy: number): void {
    this.turn -= dx * 0.008;
    this.tilt = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, this.tilt + dy * 0.008));
  }

  pan(dx: number, dy: number): void {
    const { right, up } = this.axes();
    const [a, b] = [-dx / this.scale, dy / this.scale];
    this.target = { x: this.target.x + right.x * a + up.x * b, y: this.target.y + right.y * a + up.y * b, z: this.target.z + right.z * a + up.z * b };
  }

  zoomAt(s: Vec, factor: number): void {
    const next = Math.min(1e7, Math.max(1e-7, this.scale * factor));
    const k = 1 - this.scale / next;
    // Punkt pod kursorem zostaje na miejscu, więc środek przesuwa się w jego stronę.
    this.pan(-(s.x - this.width / 2) * k, -(s.y - this.height / 2) * k);
    this.scale = next;
  }

  look(name: Look): void { [this.turn, this.tilt] = LOOKS[name].map((a) => a * DEG) as [number, number]; }

  /** top: wysokość paska zasłaniającego górę widoku. */
  fit(b: Box3, top = 0, margin = 0.08): void {
    this.target = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2, z: (b.minZ + b.maxZ) / 2 };
    const { right, up } = this.axes();
    let [w, h] = [1e-9, 1e-9];
    for (const x of [b.minX, b.maxX]) for (const y of [b.minY, b.maxY]) for (const z of [b.minZ, b.maxZ]) {
      const r = { x: x - this.target.x, y: y - this.target.y, z: z - this.target.z };
      w = Math.max(w, 2 * Math.abs(dot(r, right)));
      h = Math.max(h, 2 * Math.abs(dot(r, up)));
    }
    this.scale = Math.min(1e7, Math.min(this.width / w, Math.max(this.height - top, 50) / h) * (1 - 2 * margin));
    this.pan(0, top / 2);
  }
}

const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;

/** Punkt promienia na płaszczyźnie rysunku; null, gdy patrzymy prawie wzdłuż niej. */
export function onPlane({ o, d }: Ray, z = 0): Vec | null {
  if (Math.abs(d.z) < 0.01) return null;
  const t = (z - o.z) / d.z;
  return { x: o.x + d.x * t, y: o.y + d.y * t };
}

/** Wysokość nad punktem base wskazana kursorem; null w widoku z góry, gdzie pionu nie widać. */
export function riseAt(cam: Camera, base: Vec, screen: Vec): number | null {
  const { up } = cam.axes();
  if (Math.abs(up.z) < 0.05) return null;
  return (cam.toScreen({ ...base, z: 0 }).y - screen.y) / (up.z * cam.scale);
}

export interface Hit { e: SolidEnt; p: Vec3; t: number; /** Numer trójkąta siatki. */ triangle: number }

/** Najbliższa bryła na drodze promienia. */
export function hitSolid(ray: Ray, solids: Iterable<SolidEnt>): Hit | null {
  let best: Hit | null = null;
  for (const e of solids) {
    if (!crosses(ray, box3(e))) continue;
    const local = intoShape(ray, e.m);
    if (!local) continue;
    const near = hitMesh(local, e.shape.pos, e.shape.idx);
    const t = near?.t ?? Infinity;
    if (near && (!best || t < best.t)) best = { e, t, triangle: near.triangle, p: { x: ray.o.x + ray.d.x * t, y: ray.o.y + ray.d.y * t, z: ray.o.z + ray.d.z * t } };
  }
  return best;
}

/** Ściana bliżej patrzącego niż wszystkie inne; numer jak w faces.ts. blockers to wszystko, co może ją zasłaniać. */
export function hitFace(ray: Ray, solids: readonly SolidEnt[], blockers: readonly SolidEnt[] = solids): { e: SolidEnt; i: number } | null {
  const hit = hitSolid(ray, blockers);
  return hit && hit.e.shape.brep && solids.includes(hit.e) ? { e: hit.e, i: faceOf(hit.e.shape, hit.triangle) } : null;
}

/** Krawędź bryły: numer w e.shape.edges. */
export interface EdgeHit { e: SolidEnt; i: number }

/** Widoczna krawędź najbliżej kursora, najdalej reach pikseli; blockers to wszystko, co może ją zasłaniać. Siatki bez dokładnego kształtu nie mają krawędzi do obróbki. */
export function hitEdge(cam: Camera, s: Vec, solids: readonly SolidEnt[], reach: number, blockers: readonly SolidEnt[] = solids): EdgeHit | null {
  const near: { e: SolidEnt; i: number; d: number; x: number; y: number; depth: number }[] = [];
  for (const e of solids) {
    if (!e.shape.brep) continue;
    e.shape.edges.forEach((line, i) => {
      let best: (typeof near)[number] | null = null;
      let a = cam.toScreen(apply3(e.m, line[0]!, line[1]!, line[2]!));
      for (let k = 3; k < line.length; k += 3) {
        const b = cam.toScreen(apply3(e.m, line[k]!, line[k + 1]!, line[k + 2]!));
        const [ux, uy] = [b.x - a.x, b.y - a.y];
        const l2 = ux * ux + uy * uy;
        // Krawędź widziana na wprost jest punktem; liczy się wtedy jej bliższy koniec.
        const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((s.x - a.x) * ux + (s.y - a.y) * uy) / l2)) : a.depth > b.depth ? 0 : 1;
        const [x, y] = [a.x + ux * t, a.y + uy * t];
        const d = Math.hypot(s.x - x, s.y - y);
        if (d <= reach && (!best || d < best.d)) best = { e, i, d, x, y, depth: a.depth + (b.depth - a.depth) * t };
        a = b;
      }
      if (best) near.push(best);
    });
  }
  // Przy prawie równej odległości wygrywa krawędź bliżej patrzącego.
  near.sort((a, b) => (Math.abs(a.d - b.d) > 1.5 ? a.d - b.d : b.depth - a.depth));
  for (const c of near) {
    const front = hitSolid(cam.ray(c), blockers);
    const b = box3(c.e);
    const slack = Math.max(1.5 / cam.scale, Math.hypot(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ) * 2e-3);
    if (!front || -front.t <= c.depth + slack) return { e: c.e, i: c.i };
  }
  return null;
}

/** Prosta promienia przecina prostopadłościan? Rzut jest równoległy, więc liczy się także to, co za płaszczyzną ekranu. */
function crosses({ o, d }: Ray, b: Box3): boolean {
  let [lo, hi] = [-Infinity, Infinity];
  for (const [p, q, a, c] of [[o.x, d.x, b.minX, b.maxX], [o.y, d.y, b.minY, b.maxY], [o.z, d.z, b.minZ, b.maxZ]] as const) {
    if (Math.abs(q) < 1e-12) { if (p < a || p > c) return false; continue; }
    const [s, t] = [(a - p) / q, (c - p) / q];
    lo = Math.max(lo, Math.min(s, t));
    hi = Math.min(hi, Math.max(s, t));
  }
  return lo <= hi;
}

/** Promień w układzie kształtu; parametr t zostaje ten sam. */
function intoShape({ o, d }: Ray, m: Mat3D): Ray | null {
  const inv = invert3(m);
  if (!inv) return null;
  const p = apply3(inv, d.x, d.y, d.z);
  return { o: apply3(inv, o.x, o.y, o.z), d: { x: p.x - inv[9], y: p.y - inv[10], z: p.z - inv[11] } };
}

export function invert3(m: Mat3D): Mat3D | null {
  const [a, b, c, d, e, f, g, h, i, x, y, z] = m;
  const [A, B, C] = [e * i - f * h, c * h - b * i, b * f - c * e];
  const det = a * A + d * B + g * C;
  if (!(Math.abs(det) > 1e-300)) return null;
  const k = 1 / det;
  const r = [A * k, B * k, C * k, (f * g - d * i) * k, (a * i - c * g) * k, (c * d - a * f) * k, (d * h - e * g) * k, (b * g - a * h) * k, (a * e - b * d) * k] as const;
  return [...r, -(r[0] * x + r[3] * y + r[6] * z), -(r[1] * x + r[4] * y + r[7] * z), -(r[2] * x + r[5] * y + r[8] * z)];
}

function hitMesh({ o, d }: Ray, pos: readonly number[], idx: readonly number[]): { t: number; triangle: number } | null {
  let best: { t: number; triangle: number } | null = null;
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i]! * 3, idx[i + 1]! * 3, idx[i + 2]! * 3];
    const [ax, ay, az] = [pos[a]!, pos[a + 1]!, pos[a + 2]!];
    const [ux, uy, uz, wx, wy, wz] = [pos[b]! - ax, pos[b + 1]! - ay, pos[b + 2]! - az, pos[c]! - ax, pos[c + 1]! - ay, pos[c + 2]! - az];
    const [px, py, pz] = [d.y * wz - d.z * wy, d.z * wx - d.x * wz, d.x * wy - d.y * wx];
    const det = ux * px + uy * py + uz * pz;
    if (det === 0) continue;
    const [sx, sy, sz] = [o.x - ax, o.y - ay, o.z - az];
    const u = (sx * px + sy * py + sz * pz) / det;
    if (u < 0 || u > 1) continue;
    const [qx, qy, qz] = [sy * uz - sz * uy, sz * ux - sx * uz, sx * uy - sy * ux];
    const v = (d.x * qx + d.y * qy + d.z * qz) / det;
    if (v < 0 || u + v > 1) continue;
    const t = (wx * qx + wy * qy + wz * qz) / det;
    if (!best || t < best.t) best = { t, triangle: i / 3 };
  }
  return best;
}

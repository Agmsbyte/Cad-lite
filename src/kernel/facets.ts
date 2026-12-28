import type { TopoDS_Shape } from 'replicad-opencascadejs';
import { faceTriangles } from '../document/faces';
import { cross3, dot3 } from '../document/looks';
import type { Shape } from '../document/types';
import type { Vec3 } from '../geometry/mat3d';
import type { Side } from './holes';
import type { Runner } from './ops';

const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });
const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });

export interface Triangle { readonly p: readonly [Vec3, Vec3, Vec3]; readonly mid: Vec3; readonly size: number }
export const triangles = ({ pos, idx }: Pick<Shape, 'pos' | 'idx'>): Triangle[] => Array.from({ length: idx.length / 3 }, (_, t) => {
  const p = [0, 1, 2].map((k) => { const i = idx[t * 3 + k]! * 3; return { x: pos[i]!, y: pos[i + 1]!, z: pos[i + 2]! }; }) as [Vec3, Vec3, Vec3];
  const n = cross3(minus(p[1], p[0]), minus(p[2], p[0]));
  return { p, mid: { x: (p[0].x + p[1].x + p[2].x) / 3, y: (p[0].y + p[1].y + p[2].y) / 3, z: (p[0].z + p[1].z + p[2].z) / 3 }, size: Math.hypot(n.x, n.y, n.z) };
});
/** Odległość punktu od trójkąta. */
export function awayFrom(q: Vec3, { p, size }: Triangle): number {
  const n = cross3(minus(p[1], p[0]), minus(p[2], p[0]));
  const sides = [0, 1, 2].map((i) => [p[i]!, p[(i + 1) % 3]!] as const);
  if (size > 0 && sides.every(([a, b]) => dot3(cross3(minus(b, a), minus(q, a)), n) >= 0)) return Math.abs(dot3(minus(q, p[0]), n)) / size;
  return Math.min(...sides.map(([a, b]) => {
    const [u, w] = [minus(b, a), minus(q, a)];
    const t = Math.max(0, Math.min(1, dot3(u, w) / (dot3(u, u) || 1)));
    const d = minus(q, walk(a, u, t));
    return Math.hypot(d.x, d.y, d.z);
  }));
}

/** Trójkąty ścian, z jednej siatki całej bryły. Osobna siatka każdej ściany trwałaby dłużej, a na drobnych ścianach bywa, że się nie udaje. */
export class Skins {
  private readonly known = new WeakMap<Side, Triangle[]>();
  constructor(private readonly k: Runner) {}
  /** Ściany bryły razem z ich trójkątami. */
  add(shape: TopoDS_Shape, sides: readonly Side[]): readonly Side[] {
    const mesh = this.k.triangles(shape);
    sides.forEach((x, i) => { const l = faceTriangles(mesh, i).flat(); this.known.set(x, triangles({ pos: l.flatMap((p) => [p.x, p.y, p.z]), idx: l.map((_, n) => n) }).filter((t) => t.size > 0)); });
    return sides;
  }
  of(x: Side): Triangle[] { return this.known.get(x)!; }
  /** Kierunek na zewnątrz w środku największego trójkąta. */
  facing(x: Side): Vec3 { const { p, size } = this.main(x); const n = cross3(minus(p[1], p[0]), minus(p[2], p[0])); return { x: n.x / size, y: n.y / size, z: n.z / size }; }
  /** Największy trójkąt ściany; jego środek leży na niej na pewno. */
  main(x: Side): Triangle { return this.of(x).reduce((best, t) => (t.size > best.size ? t : best)); }

  /**
   * Te same ściany na bryle, z której coś zdjęto albo do której coś dodano: ściana, na której leży środek największego trójkąta.
   * null, gdy którejś już nie ma.
   */
  same(picked: readonly Side[], sides: readonly Side[], slack: number): Side[] | null {
    const found = picked.map((x) => {
      const p = this.main(x).mid;
      const near = sides.map((y) => this.of(y).reduce((d, t) => Math.min(d, awayFrom(p, t)), Infinity));
      const i = near.indexOf(Math.min(...near));
      return near[i]! < slack ? sides[i]! : null;
    });
    return found.every((x) => !!x) ? [...new Set(found as Side[])] : null;
  }
}

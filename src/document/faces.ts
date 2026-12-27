import type { Vec3 } from '../geometry/mat3d';
import type { Shape } from './types';

/**
 * Ściany bryły odczytane z jej siatki. Każda ściana ma w siatce własne wierzchołki, więc trójkąty, które się nimi łączą, należą
 * do jednej ściany, a kolejność jest taka sama jak w dokładnym kształcie. Dzięki temu numer ściany znaczy to samo tutaj i w silniku.
 */
type Mesh = Pick<Shape, 'pos' | 'idx'>;
const known = new WeakMap<readonly number[], { of: Int32Array; lists: number[][] }>();

function split({ pos, idx }: Mesh): { of: Int32Array; lists: number[][] } {
  let s = known.get(idx);
  if (s) return s;
  const up = Int32Array.from({ length: pos.length / 3 }, (_, i) => i);
  const root = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]!]!; return i; };
  for (let i = 0; i < idx.length; i += 3) { const a = root(idx[i]!); up[root(idx[i + 1]!)] = a; up[root(idx[i + 2]!)] = root(a); }
  const names = new Map<number, number>();
  const of = new Int32Array(idx.length / 3);
  const lists: number[][] = [];
  for (let t = 0; t < of.length; t++) {
    const r = root(idx[t * 3]!);
    let n = names.get(r);
    if (n === undefined) { names.set(r, n = lists.length); lists.push([]); }
    of[t] = n;
    lists[n]!.push(t);
  }
  known.set(idx, (s = { of, lists }));
  return s;
}

const vertex = (m: Mesh, i: number): Vec3 => ({ x: m.pos[i * 3]!, y: m.pos[i * 3 + 1]!, z: m.pos[i * 3 + 2]! });
export const faceCount = (m: Mesh): number => split(m).lists.length;
/** Numer ściany, do której należy trójkąt. */
export const faceOf = (m: Mesh, triangle: number): number => split(m).of[triangle]!;
export const faceTriangles = (m: Mesh, face: number): Vec3[][] => (split(m).lists[face] ?? []).map((t) => [0, 1, 2].map((k) => vertex(m, m.idx[t * 3 + k]!)));

/** Brzeg ściany jako odcinki. Szew walca ma trójkąty po obu stronach, więc do brzegu nie należy. */
export function faceRim(m: Mesh, face: number): [Vec3, Vec3][] {
  const sides = new Map<string, [Vec3, Vec3] | null>();
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  for (const t of faceTriangles(m, face)) for (let k = 0; k < 3; k++) {
    const [a, b] = [t[k]!, t[(k + 1) % 3]!];
    const name = [key(a), key(b)].sort().join(';');
    sides.set(name, sides.has(name) ? null : [a, b]);
  }
  return [...sides.values()].filter((x) => !!x);
}

/** Kierunek na zewnątrz płaskiej ściany; null, gdy ściana jest krzywa. */
export function faceNormal(m: Mesh, face: number): Vec3 | null {
  const all = faceTriangles(m, face).map(([a, b, c]) => {
    const [u, w] = [{ x: b!.x - a!.x, y: b!.y - a!.y, z: b!.z - a!.z }, { x: c!.x - a!.x, y: c!.y - a!.y, z: c!.z - a!.z }];
    return { x: u.y * w.z - u.z * w.y, y: u.z * w.x - u.x * w.z, z: u.x * w.y - u.y * w.x };
  });
  const sum = all.reduce((s, n) => ({ x: s.x + n.x, y: s.y + n.y, z: s.z + n.z }), { x: 0, y: 0, z: 0 });
  const l = Math.hypot(sum.x, sum.y, sum.z);
  // Na krzywej ścianie kierunki trójkątów się rozchodzą i ich suma jest krótsza niż suma długości.
  return l > 0 && l > all.reduce((s, n) => s + Math.hypot(n.x, n.y, n.z), 0) * (1 - 1e-6) ? { x: sum.x / l, y: sum.y / l, z: sum.z / l } : null;
}

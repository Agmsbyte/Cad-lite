import type { Mat3D, Vec3 } from '../geometry/mat3d';
import { moveFeature, withIds } from './features';
import { cross3, dot3 } from './looks';
import { LENGTHS, headOf, longestFor } from './screws';
import type { EntityId, Feature, ScrewMark, Shape } from './types';

export interface JointPart { readonly id: EntityId; readonly shape: Shape; readonly m: Mat3D }
/**
 * Miejsce na śrubę, w jednostkach rysunku: część pod łbem, część z gwintem, punkt, od którego mierzy się długość śruby, i kierunek w głąb.
 * grip to droga od tego punktu do gwintu, thread długość gwintu, a deep głębokość otworu, w którym śruba może się kończyć.
 */
export interface Joint {
  readonly head: EntityId; readonly tap: EntityId; readonly size: string; readonly seat: '' | 'bore' | 'sink';
  readonly at: Vec3; readonly dir: Vec3; readonly grip: number; readonly thread: number; readonly deep: number;
}

const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });
const flip = (d: Vec3): Vec3 => ({ x: 0 - d.x, y: 0 - d.y, z: 0 - d.z });
/** Jak daleko od wejścia kończy się otwór na wylot. */
const endOf = (f: Feature): number => Math.max(f.reach ?? f.depth ?? 0, ...(f.walls ?? []).map((w) => w[1]));

/** Otwory przelotowe, które trafiają w gwint innej bryły. Między łbem a gwintem może leżeć kilka części jedna na drugiej. mm to milimetry w jednostce rysunku. */
export function jointsOf(parts: readonly JointPart[], mm: number): Joint[] {
  const holes = parts.flatMap((p) => withIds(p.shape.features ?? []).filter((f) => f.kind === 'hole').map((f) => ({ id: p.id, f: moveFeature(f, p.m) })));
  const clear = holes.filter(({ f }) => !f.thread && f.depth === null);
  return holes.filter(({ f }) => f.thread).flatMap(({ id, f }): Joint[] => {
    const { d, name, length } = f.thread!;
    const through = f.depth === null;
    // Gwint na wylot przyjmie śrubę z obu stron.
    for (const [mouth, dir] of [[f.at, f.dir], ...(through ? [[walk(f.at, f.dir, endOf(f)), flip(f.dir)] as const] : [])] as const) {
      const stack: { id: EntityId; f: Feature; from: number }[] = [];
      let level = 0;
      for (;;) {
        const next = clear.flatMap((c) => {
          if (c.id === id || stack.some((x) => x.id === c.id) || c.f.d < d * 1.005 || c.f.d > d * 1.45 || Math.abs(dot3(c.f.dir, dir)) < 1 - 1e-6) return [];
          const off = cross3(minus(c.f.at, mouth), dir);
          if (Math.hypot(off.x, off.y, off.z) > (c.f.d - d) / 4 + d * 1e-4) return [];
          const [p, q] = [dot3(minus(c.f.at, mouth), dir), dot3(minus(walk(c.f.at, c.f.dir, endOf(c.f)), mouth), dir)];
          const [from, to] = [Math.min(p, q), Math.max(p, q)];
          return to > level + d * 1e-2 || to < level - d * 0.5 ? [] : [{ ...c, from, to }];
        }).reduce<{ id: EntityId; f: Feature; from: number; to: number } | null>((a, b) => (a && a.to >= b.to ? a : b), null);
        if (!next) break;
        stack.push(next);
        level = next.from;
      }
      const top = stack.at(-1);
      if (!top) continue;
      // Pogłębienie liczy się tylko od strony łba.
      const recess = dot3(top.f.dir, dir) > 0 ? top.f.head : undefined;
      const sunk = headOf('ISO 10642', name);
      const drop = recess?.kind === 'bore' ? recess.depth : recess && sunk ? (recess.d - sunk.d / mm) / 2 : 0;
      const base = !through && f.head?.kind === 'bore' ? f.head.depth : 0;
      const run = through ? endOf(f) : f.depth!;
      return [{ head: top.id, tap: id, size: name, seat: recess?.kind ?? '', at: walk(mouth, dir, top.from + drop), dir, grip: -top.from - drop, thread: length === null ? run : Math.min(base + length, run), deep: through ? Infinity : run }];
    }
    return [];
  });
}

export interface ScrewWish { readonly norm?: ScrewMark['norm'] | undefined; readonly length?: number | undefined }
/** Które normy pasują do tego miejsca. */
export const normsFor = (seat: Joint['seat']): readonly ScrewMark['norm'][] => (seat === 'sink' ? ['ISO 10642'] : seat === 'bore' ? ['ISO 4762'] : ['ISO 4762', 'ISO 4017']);
/** Długości, które mieszczą się w tym miejscu: gwint trzyma co najmniej na pół średnicy, a koniec nie opiera się o dno otworu. */
export function lengthsFor(j: Joint, mm: number): number[] {
  const d = Number(/^M([\d,]+)/.exec(j.size)![1]!.replace(',', '.'));
  return LENGTHS.filter((l) => l >= j.grip * mm + d * 0.5 && l <= (j.grip + Math.min(j.deep, j.thread + d * 4)) * mm + 1e-6);
}
/** Śruba do tego miejsca; null, gdy żadna z typoszeregu nie pasuje. Życzenie liczy się, gdy da się je spełnić. */
export function screwFor(j: Joint, mm: number, wish: ScrewWish = {}): ScrewMark | null {
  const norms = normsFor(j.seat).filter((n) => headOf(n, j.size));
  const norm = norms.find((n) => n === wish.norm) ?? norms[0];
  const length = wish.length !== undefined && lengthsFor(j, mm).includes(wish.length) ? wish.length : longestFor(j.grip * mm, j.thread * mm);
  return norm && length !== null ? { norm, size: j.size, length } : null;
}
/** Położenie śruby: oś z w stronę łba. */
export function placeOf(j: Pick<Joint, 'at' | 'dir'>): Mat3D {
  const z = flip(j.dir);
  const c = cross3(Math.abs(z.z) > 0.9 ? { x: 0, y: 1, z: 0 } : { x: 0, y: 0, z: 1 }, z);
  const l = Math.hypot(c.x, c.y, c.z);
  const x = { x: c.x / l, y: c.y / l, z: c.z / l };
  const y = cross3(z, x);
  return [x.x, x.y, x.z, y.x, y.y, y.z, z.x, z.y, z.z, j.at.x, j.at.y, j.at.z];
}

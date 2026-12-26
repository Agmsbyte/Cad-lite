import type { Vec3 } from '../geometry/mat3d';
import type { Vec } from '../geometry/vec';

/** Kierunek, z którego oglądamy bryłę. */
export type LookName = 'front' | 'top' | 'left' | 'right' | 'back' | 'bottom' | 'iso';
const [A, B] = [Math.SQRT1_2, 1 / Math.sqrt(3)];

/** Osie rzutu w układzie modelu: w prawo, w górę i do patrzącego. */
export interface Frame { readonly right: Vec3; readonly up: Vec3; readonly back: Vec3 }

/** Widoki podstawowe. W układzie europejskim widok z góry leży pod widokiem z przodu, a widok od lewej po jego prawej stronie. */
export const LOOKS: Record<LookName, Frame & { label: string }> = {
  front: { label: 'Z przodu', right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: 0, y: -1, z: 0 } },
  top: { label: 'Z góry', right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, back: { x: 0, y: 0, z: 1 } },
  left: { label: 'Od lewej', right: { x: 0, y: -1, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: -1, y: 0, z: 0 } },
  right: { label: 'Od prawej', right: { x: 0, y: 1, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: 1, y: 0, z: 0 } },
  back: { label: 'Z tyłu', right: { x: -1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: 0, y: 1, z: 0 } },
  bottom: { label: 'Od dołu', right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: -1, z: 0 }, back: { x: 0, y: 0, z: -1 } },
  iso: { label: 'Izometria', right: { x: A, y: A, z: 0 }, up: { x: -A * B, y: A * B, z: Math.sqrt(2) * B }, back: { x: B, y: -B, z: B } },
};

export const dot3 = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
/** Punkt przestrzeni na płaszczyźnie rzutu. */
export const project = (f: Frame, p: Vec3): Vec => ({ x: dot3(p, f.right), y: dot3(p, f.up) });
/** Punkt lub kierunek z płaszczyzny rzutu w przestrzeni; głębokość wynosi zero. */
export const unproject = (f: Frame, p: Vec): Vec3 => ({ x: f.right.x * p.x + f.up.x * p.y + 0, y: f.right.y * p.x + f.up.y * p.y + 0, z: f.right.z * p.x + f.up.z * p.y + 0 });
/** Dodanie zera zamienia -0 na 0, którego plik i tak nie rozróżnia. */
const vec = (x: number, y: number, z: number): Vec3 => ({ x: x + 0, y: y + 0, z: z + 0 });
export const cross3 = (a: Vec3, b: Vec3): Vec3 => vec(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const minus = (a: Vec3): Vec3 => vec(-a.x, -a.y, -a.z);

/** Przekrój ma własne osie, zwykły rzut bierze je z nazwy widoku. */
export const frameOf = (e: { readonly look: LookName; readonly section?: Frame }): Frame => e.section ?? LOOKS[e.look];
/** Czy oba rzuty patrzą z tej samej strony? Przekroje mogą przy tym ciąć w różnych miejscach. */
export const sameFrame = (a: Frame, b: Frame): boolean => a === b || (['right', 'up', 'back'] as const).every((k) => a[k].x === b[k].x && a[k].y === b[k].y && a[k].z === b[k].z);

/**
 * Osie przekroju, na który patrzymy w kierunku n (wektor jednostkowy na płaszczyźnie rzutu macierzystego).
 * Pionowa płaszczyzna daje przekrój stojący prosto, tak jak widoki z przodu i z boku. Przy innych przekrój
 * leży równolegle do rzutu, więc postawiony w kierunku strzałek ma z nim wspólną linię.
 */
export function sectionFrame(parent: Frame, n: Vec): Frame {
  const back = minus(unproject(parent, n));
  if (Math.abs(back.z) < 1e-9) { const up = vec(0, 0, 1); return { right: cross3(up, back), up, back }; }
  const flat = Math.abs(n.y) >= Math.abs(n.x);
  const s = flat ? Math.sign(n.y) || 1 : -Math.sign(n.x) || 1;
  // Kierunek linii cięcia, zawsze w prawo albo w górę.
  const along = minus(unproject(parent, { x: -n.y * s, y: n.x * s }));
  return flat ? { right: along, up: cross3(back, along), back } : { right: cross3(along, back), up: along, back };
}

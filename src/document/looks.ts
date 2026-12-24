import type { Vec3 } from '../geometry/mat3d';
import type { Vec } from '../geometry/vec';

/** Kierunek, z którego oglądamy bryłę. */
export type LookName = 'front' | 'top' | 'left' | 'right' | 'back' | 'bottom' | 'iso';
const [A, B] = [Math.SQRT1_2, 1 / Math.sqrt(3)];

/** Osie rzutu: w prawo, w górę i do patrzącego. W układzie europejskim widok z góry leży pod widokiem z przodu, a widok od lewej po jego prawej stronie. */
export const LOOKS: Record<LookName, { label: string; right: Vec3; up: Vec3; back: Vec3 }> = {
  front: { label: 'Z przodu', right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: 0, y: -1, z: 0 } },
  top: { label: 'Z góry', right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 1, z: 0 }, back: { x: 0, y: 0, z: 1 } },
  left: { label: 'Od lewej', right: { x: 0, y: -1, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: -1, y: 0, z: 0 } },
  right: { label: 'Od prawej', right: { x: 0, y: 1, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: 1, y: 0, z: 0 } },
  back: { label: 'Z tyłu', right: { x: -1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: 0, y: 1, z: 0 } },
  bottom: { label: 'Od dołu', right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: -1, z: 0 }, back: { x: 0, y: 0, z: -1 } },
  iso: { label: 'Izometria', right: { x: A, y: A, z: 0 }, up: { x: -A * B, y: A * B, z: Math.sqrt(2) * B }, back: { x: B, y: -B, z: B } },
};

const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
/** Punkt przestrzeni na płaszczyźnie rzutu. */
export const project = (look: LookName, p: Vec3): Vec => ({ x: dot(p, LOOKS[look].right), y: dot(p, LOOKS[look].up) });

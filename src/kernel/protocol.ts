import type { Path } from '../geometry/curves';
import type { Frame } from '../document/looks';
import type { Mat3D, Vec3 } from '../geometry/mat3d';
import type { Projection, Shape } from '../document/types';
import type { Vec } from '../geometry/vec';

/** Pełna elipsa: środek, dłuższa półoś i stosunek półosi (najwyżej 1). */
export interface Oval { readonly c: Vec; readonly major: Vec; readonly ratio: number }
export type Loop = Path | Oval;
export const isOval = (l: Loop): l is Oval => 'ratio' in l;
/** Zamknięty obrys z otworami, na płaszczyźnie rysunku. */
export interface Profile { readonly outer: Loop; readonly holes: readonly Loop[] }
/** Dokładny kształt razem z położeniem w rysunku. */
export interface Placed { readonly brep: string; readonly m: Mat3D }

export type Job =
  | { op: 'extrude'; profiles: readonly Profile[]; height: number }
  | { op: 'revolve'; profiles: readonly Profile[]; axis: readonly [Vec, Vec]; angle: number }
  | { op: 'box'; w: number; d: number; h: number }
  | { op: 'cylinder'; r: number; h: number }
  | { op: 'sphere'; r: number }
  /** subtract: od brył a odejmuje b; w pozostałych a i b liczą się razem. */
  | { op: 'union' | 'subtract' | 'intersect'; a: readonly Placed[]; b: readonly Placed[] }
  /** Zaokrąglenie albo faza. edges to krawędzie z kształtu bryły, size w jednostkach rysunku; wynik zostaje w układzie bryły. */
  | { op: 'fillet' | 'chamfer'; a: Placed; edges: readonly (readonly number[])[]; size: number }
  /** cut: punkt płaszczyzny przekroju, prostopadłej do kierunku patrzenia. */
  | { op: 'project'; a: readonly Placed[]; frame: Frame; cut?: Vec3 }
  /** toMm i fromMm: ile milimetrów ma jednostka rysunku. */
  | { op: 'stepOut'; a: readonly Placed[]; toMm: number }
  | { op: 'stepIn'; text: string; fromMm: number };

export interface JobResult { shapes?: Shape[]; text?: string; projection?: Projection }

/** Błąd zrozumiały dla użytkownika. */
export class KernelError extends Error {}

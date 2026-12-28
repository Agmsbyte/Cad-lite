import type { Vec3 } from '../geometry/mat3d';
import type { Hollow, Shape, SolidEnt } from './types';

/** Dlaczego grubości skorupy nie da się już zmienić. */
export const WHY_FIXED: Readonly<Record<NonNullable<Hollow['fixed']>, string>> = {
  rim: 'Zaokrąglono albo sfazowano brzeg otwarcia tej skorupy, więc grubości nie da się zmienić. Cofnij to i zmień najpierw grubość',
  draft: 'Po zrobieniu skorupy pochylono ściany tej bryły, więc grubości nie da się zmienić. Cofnij pochylenie i zmień najpierw grubość',
};

/** Grubość ścianek w jednostkach rysunku; null, gdy bryła nie jest skorupą. */
export const thicknessOf = (e: SolidEnt): number | null => (e.shape.hollow ? e.shape.hollow.t * Math.hypot(e.m[0], e.m[1], e.m[2]) : null);
/** Ile otwartych ścian pamięta skorupa. */
export const gatesOf = (s: Shape): number => (s.hollow && !s.hollow.fixed ? s.hollow.gates.length : 0);

/** Czy otwarcie skorupy jest okrągłe, czyli nie ma naroży? */
export function roundMouth(s: Shape): boolean {
  const gate = s.hollow && !s.hollow.fixed ? s.hollow.gates[0] : undefined;
  if (!gate) return false;
  return s.edges.some((e) => {
    const n = e.length / 3;
    const at = (i: number): Vec3 => ({ x: e[i * 3]!, y: e[i * 3 + 1]!, z: e[i * 3 + 2]! });
    const far = (p: Vec3, q: Vec3) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
    const size = far(at(0), at(Math.floor(n / 2)));
    if (n < 9 || far(at(0), at(n - 1)) > size * 1e-3) return false;
    const c = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < n - 1; i++) { const p = at(i); c.x += p.x / (n - 1); c.y += p.y / (n - 1); c.z += p.z / (n - 1); }
    const r = far(c, at(0));
    // Okrąg musi obiegać otwarcie, a nie być otworem na śrubę w brzegu.
    return far(c, gate) < r && Array.from({ length: n }, (_, i) => far(c, at(i))).every((x) => Math.abs(x - r) < r * 1e-2);
  });
}

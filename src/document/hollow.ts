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

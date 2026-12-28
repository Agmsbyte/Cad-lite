import type { Curve } from '../geometry/curves';
import { cutCurve, cutLoop } from '../geometry/halfplane';
import { tidy } from '../geometry/tidy';
import type { Vec } from '../geometry/vec';
import type { Half, HalfLine, Projection, ViewEnt } from './types';

/**
 * Półprzekrój. Patrząc prostopadle, jedna połowa wygląda dokładnie jak zwykły widok, a druga jak pełny przekrój,
 * więc wystarczy złożyć je na osi. Granicą jest oś, dlatego krawędź leżąca na niej nie należy do żadnej połowy.
 */
export function joinHalves(seen: Projection, cut: Projection, line: HalfLine): Projection {
  const { axis, at, side } = line;
  const both = (a: readonly Curve[] = [], b: readonly Curve[] = []) => [...a.flatMap((c) => cutCurve(c, axis, at, side === 1 ? -1 : 1)), ...b.flatMap((c) => cutCurve(c, axis, at, side))];
  const threads = seen.threads || cut.threads ? { visible: both(seen.threads?.visible, cut.threads?.visible), hidden: both(seen.threads?.hidden, cut.threads?.hidden) } : undefined;
  return {
    // Kreski przechodzące przez oś łączą się z powrotem, żeby wymiar trafiał w prawdziwe końce.
    ...tidy(both(seen.visible, cut.visible), both(seen.hidden, cut.hidden)),
    axes: tidy(both(seen.axes, cut.axes)).visible,
    ...(cut.behind && { behind: tidy(both(seen.behind, cut.behind)).visible }),
    cuts: (cut.cuts ?? []).map((c) => ({ part: c.part, loops: c.loops.flatMap((l) => cutLoop(l, axis, at, side)) })).filter((c) => c.loops.length),
    ...(threads && { threads: tidy(threads.visible, threads.hidden) }), half: line,
  };
}

/** Czy punkt płaszczyzny rzutu leży w połowie z przekrojem? */
export const inCut = (h: Pick<HalfLine, 'axis' | 'at' | 'side'>, q: Vec): boolean => (q[h.axis] - h.at) * h.side > 1e-9 * (1 + Math.abs(h.at));

/** Rzut jako półprzekrój albo znów cały. Krawędzi niewidocznych w półprzekroju się nie rysuje, bo widać je w drugiej połowie. */
export function setHalf(e: ViewEnt, half: Half | null): ViewEnt {
  const { half: _, ...rest } = e;
  return half ? { ...rest, hidden: e.half ? e.hidden : false, half } : { ...rest, hidden: true };
}

/** Domyślna strona według normy: po prawej od osi pionowej, pod osią poziomą. */
export const usual = (axis: Half['axis']): 1 | -1 => (axis === 'x' ? 1 : -1);

/** Co w rzucie jest otwarte. Zmiana tego odsłania wnętrze, ale nie rusza bryły. */
export const openKey = (p: Projection): string => `${p.half?.key ?? ''}|${p.cutouts?.key ?? ''}`;

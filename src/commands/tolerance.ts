import { TOL_HELP, formatTol, isFit, parseTol } from '../document/tolerance';
import type { DimEnt } from '../document/types';
import { type CommandContext, type CommandDef, type Script, askObjects, askText } from '../interaction/command';

/** Ta sama tolerancja dla wszystkich wybranych wymiarów. */
function* tolerance(ctx: CommandContext): Script {
  const dims = (yield* askObjects(ctx, 'Wybierz wymiary i naciśnij Enter')).filter((e): e is DimEnt => e.type === 'dim' && ctx.doc.isEditable(e));
  if (!dims.length) { ctx.print('Tolerancję dostają tylko wymiary. Najpierw zwymiaruj rysunek'); return; }
  const now = formatTol(dims[0]!.tol, ctx.doc.settings);
  for (;;) {
    const s = (yield* askText(`Tolerancja, ${TOL_HELP}`, now || undefined))?.trim();
    if (!s) return;
    const tol = s === '-' ? undefined : parseTol(s);
    if (tol === null) { ctx.print(`Nie rozumiem „${s}”. Wpisz ${TOL_HELP}, a minus usuwa tolerancję`); continue; }
    for (const e of dims) { const { tol: old, ...rest } = e; ctx.tx.replace(tol ? { ...rest, tol: tol.t === 'fit' && old?.t === 'fit' && old.dev ? { ...tol, dev: true } : tol } : rest); }
    if (tol?.t === 'fit' && isFit(tol.code) && dims.some((e) => e.kind === 'radius' || e.kind === 'angular')) ctx.print('Pasowanie podaje się przy średnicach i wymiarach liniowych');
    return;
  }
}

export const TOLERANCES: readonly CommandDef[] = [
  { name: 'DIMTOL', label: 'Tolerancja wymiaru', aliases: ['TOLERANCJA', 'TOL'], run: tolerance },
];

import { formatNumber } from '../document/dimension';
import type { Entity, SolidEnt } from '../document/types';
import { type CommandContext, type CommandDef, type FaceRef, type Script, askNumber } from '../interaction/command';
import { compute, inModel, placed } from './solids';

const same = (a: FaceRef, b: FaceRef) => a.id === b.id && a.i === b.i;

function* shell(ctx: CommandContext): Script {
  const { doc } = ctx;
  const usable = (e: Entity): e is SolidEnt => e.type === 'solid' && !!e.shape.brep && doc.isEditable(e);
  if (![...doc.entities.values()].some(usable)) { ctx.print('Model nie ma brył z dokładnym kształtem. Utwórz bryłę albo wczytaj ją ze STEP'); return; }
  ctx.ui('space-open');
  let t = (ctx.vars['shell'] as number) ?? 2;
  let chosen: FaceRef[] = [];
  const shown = () => formatNumber(t, 4).replace('.', ',');
  for (;;) {
    const a = yield { kind: 'face', prompt: `Wskaż ściany do otwarcia w 3D (grubość ${shown()}${chosen.length ? `, wybrano ${chosen.length}` : ''})`, chosen, base: null, keywords: [{ key: 'G', label: 'Grubość' }] };
    if (a.t === 'enter') break;
    if (a.t === 'number') t = a.n;
    else if (a.t === 'face') {
      const f: FaceRef = { id: a.e.id, i: a.i };
      chosen = chosen.some((c) => same(c, f)) ? chosen.filter((c) => !same(c, f)) : [...chosen, f];
    } else if (a.t === 'key') {
      const n = yield* askNumber('Grubość ścianki', { def: t, positive: true });
      if (typeof n === 'number') t = n;
    }
    ctx.vars['shell'] = t;
  }
  // Wyniki trafiają do rysunku dopiero, gdy udały się wszystkie.
  const ready: SolidEnt[] = [];
  let [before, after, lost] = [0, 0, 0];
  for (const id of new Set(chosen.map((c) => c.id))) {
    const e = doc.entities.get(id) as SolidEnt;
    const shape = (yield* compute(ctx, 'Wydrążam bryłę', { op: 'shell', a: placed(e), faces: chosen.filter((c) => c.id === id).map((c) => c.i), t }))?.[0];
    if (!shape) return;
    before += e.shape.volume ?? 0;
    after += shape.volume ?? 0;
    lost += Math.max(0, (e.shape.features?.length ?? 0) - (shape.features?.length ?? 0));
    ready.push({ ...e, shape });
  }
  for (const e of ready) ctx.tx.replace(e);
  if (ready.length) ctx.print(`${ready.length > 1 ? `Wydrążono bryły (${ready.length})` : 'Wydrążono bryłę'}: ścianka ${shown()}${before > 0 ? `, zostało ${Math.max(1, Math.round((after / before) * 100))}% materiału` : ''}${lost ? `. Otwory i nadlewy, których już nie ma: ${lost}` : ''}`);
}

export const SHELLS: readonly CommandDef[] = [{ name: 'SHELL', label: 'Skorupa', aliases: ['SKORUPA', 'WYDRAZ'], run: inModel(shell) }];

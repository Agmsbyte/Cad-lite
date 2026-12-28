import { formatNumber } from '../document/dimension';
import { gatesOf } from '../document/hollow';
import { type Entity, type SolidEnt, UNIT_MM } from '../document/types';
import type { Answer, Ask, CommandContext, CommandDef, Script } from '../interaction/command';
import type { JobResult, Lid } from '../kernel/protocol';
import { lidPair, notesText } from './lidFit';
import { applyScrews, followScrews, followText } from './screws';
import { compute, inModel, placed } from './solids';

/** Pokrywa ustalona w oknie, w milimetrach. */
export type LidPlan = Lid;
let held: LidPlan | null = null;
export const holdLid = (p: LidPlan | null): void => { held = p; };

/** Skorupa, na której pokrywa może stanąć bez pytania: jedyna albo zaznaczona, z jednym otwarciem. */
export function lidTarget(solids: readonly SolidEnt[], picked: readonly Entity[]): SolidEnt | null {
  const ready = (e: SolidEnt) => gatesOf(e.shape) === 1;
  const chosen = picked.filter((e): e is SolidEnt => e.type === 'solid' && solids.includes(e));
  if (chosen.length) return chosen.length === 1 && ready(chosen[0]!) ? chosen[0]! : null;
  const shells = solids.filter(ready);
  return shells.length === 1 ? shells[0]! : null;
}

function* lid(ctx: CommandContext): Script {
  const { doc } = ctx;
  const plan = held;
  held = null;
  const solids = [...doc.entities.values()].filter((e): e is SolidEnt => e.type === 'solid' && !!e.shape.brep && !e.shape.screw && doc.isVisible(e));
  if (!solids.length) { ctx.print('Model nie ma brył z dokładnym kształtem. Zrób skorupę komendą SKORUPA albo wczytaj obudowę ze STEP'); return; }
  if (!plan) { ctx.ui('lid'); return; }
  const pair = lidPair(doc, ctx.selection.entities);
  const mm = UNIT_MM[doc.modelSettings.units];
  const spec: Lid = { plate: plan.plate / mm, height: plan.height / mm, width: plan.width / mm, gap: plan.gap / mm };
  const n = (x: number) => formatNumber(x, 3).replace('.', ',');
  const said = `płyta ${n(plan.plate)}, ${plan.height > 0 ? `rant ${n(plan.height)}×${n(plan.width)}, luz ${n(plan.gap)}` : 'bez rantu'}`;
  // Gotowa pokrywa się zmienia, a nie dostaje drugiej.
  if (pair) {
    let result: JobResult = {};
    const made = yield* compute(ctx, 'Zmieniam pokrywę', { op: 'refit', a: placed(pair.shell), lids: [placed(pair.lid)], lid: spec }, (r) => { result = r; });
    if (!made || made.length !== 2) return;
    // Bez śrub skorupa się nie zmienia, więc zostaje dokładnie taka, jaka była.
    const next: SolidEnt[] = [...(pair.lid.shape.cover!.bolts ? [{ ...pair.shell, shape: made[0]! }] : []), { ...pair.lid, shape: made[1]! }];
    const screws = yield* followScrews(ctx, next);
    for (const x of next) ctx.tx.replace(x);
    if (screws) applyScrews(ctx, screws);
    ctx.print(`Zmieniono pokrywę: ${said}${notesText(result)}${followText(screws)}`);
    return;
  }
  function* put(e: SolidEnt, face?: number): Generator<Ask, boolean, Answer> {
    const shape = (yield* compute(ctx, 'Robię pokrywę', { op: 'lid', a: placed(e), ...spec, ...(face !== undefined && { face }) }))?.[0];
    if (!shape) return false;
    const { type: _, shape: _s, id: _i, covers: _c, ...common } = e;
    const made = ctx.tx.add({ ...common, type: 'solid', shape, covers: e.id });
    ctx.selection.replace([made.id]);
    ctx.print(`Dodano pokrywę: ${said}`);
    return true;
  }
  const target = lidTarget(solids, ctx.selection.entities);
  if (target) { yield* put(target); return; }
  ctx.ui('space-open');
  for (;;) {
    const a: Answer = yield { kind: 'face', prompt: 'Wskaż w 3D płaski brzeg dookoła otwarcia', chosen: [], base: null };
    if (a.t === 'enter') return;
    // Po odmowie można od razu wskazać inną ścianę.
    if (a.t === 'face' && (yield* put(a.e, a.i))) return;
  }
}

export const LIDS: readonly CommandDef[] = [{ name: 'LID', label: 'Pokrywa', aliases: ['POKRYWA'], run: inModel(lid) }];

import { formatNumber } from '../document/dimension';
import { WHY_FIXED, thicknessOf } from '../document/hollow';
import type { Entity, EntityId, SolidEnt } from '../document/types';
import { type CommandContext, type CommandDef, type FaceRef, type Script, askNumber } from '../interaction/command';
import type { Job, JobResult } from '../kernel/protocol';
import { fitText, lidsOf } from './lidFit';
import { applyScrews, followScrews, followText } from './screws';
import { compute, inModel, placed } from './solids';

const same = (a: FaceRef, b: FaceRef) => a.id === b.id && a.i === b.i;

/** Nowa grubość wpisana w panelu. */
export interface Thickness { readonly solid: EntityId; readonly t: number }
let held: Thickness | null = null;
export const holdThickness = (t: Thickness | null): void => { held = t; };
const shownAs = (n: number) => formatNumber(n, 4).replace('.', ',');
/** Dopisek o narożach, w których schodzą się różne promienie. */
const thinAt = (least: number | undefined) => (least === undefined ? '' : `. W zaokrąglonych narożach ścianka ma co najmniej ${formatNumber(Math.floor(least * 100) / 100, 2).replace('.', ',')}`);

/** Inna grubość gotowej skorupy. Bez podanej pyta o nią. */
function* change(ctx: CommandContext, e: SolidEnt, given?: number): Script {
  const old = thicknessOf(e)!;
  const { hollow } = e.shape;
  if (hollow!.fixed) { ctx.print(WHY_FIXED[hollow!.fixed]); return; }
  const t = given ?? (yield* askNumber('Nowa grubość ścianki', { def: Number(formatNumber(old, 4)), positive: true }));
  if (typeof t !== 'number') return;
  if (!(t > 0)) { ctx.print('Grubość ścianki musi być większa od zera'); return; }
  if (shownAs(t) === shownAs(old)) { ctx.print(`Ścianka ma już grubość ${shownAs(t)}`); return; }
  // Pokrywa idzie za skorupą: obie bryły liczą się razem i zmieniają jednym krokiem.
  const lids = lidsOf(ctx.doc, e);
  let result: JobResult = {};
  const job: Job = lids.length ? { op: 'refit', a: placed(e), lids: lids.map(placed), t } : { op: 'reshell', a: placed(e), t };
  const shapes = yield* compute(ctx, lids.length ? 'Zmieniam skorupę i pokrywę' : 'Zmieniam grubość ścianki', job, (r) => { result = r; });
  const shape = shapes?.[0];
  if (!shape) return;
  const { least } = result;
  const moved = result.failed?.what === 'lid' ? [] : lids.map((x, i): SolidEnt => ({ ...x, shape: shapes![i + 1]! }));
  const screws = yield* followScrews(ctx, [{ ...e, shape }, ...moved]);
  ctx.tx.replace({ ...e, shape });
  for (const x of moved) ctx.tx.replace(x);
  if (screws) applyScrews(ctx, screws);
  const lost = (e.shape.features?.length ?? 0) - (shape.features?.length ?? 0);
  ctx.print(`Zmieniono grubość ścianki: ${shownAs(old)} → ${shownAs(t)}${hollow!.soft ? '. Zaokrąglenia wewnątrz zrób jeszcze raz' : ''}${lost > 0 ? `. Otwory i nadlewy, których już nie ma: ${lost}` : ''}${thinAt(least)}${lids.length ? fitText(result, lids) : ''}${followText(screws)}`);
}

function* shell(ctx: CommandContext): Script {
  const { doc } = ctx;
  const usable = (e: Entity): e is SolidEnt => e.type === 'solid' && !!e.shape.brep && !e.shape.screw && doc.isEditable(e);
  const wanted = held;
  held = null;
  const solids = [...doc.entities.values()].filter(usable);
  // Gdy wiadomo, o którą skorupę chodzi, nie trzeba niczego wskazywać.
  const picked = ctx.selection.entities.filter(usable);
  const known = wanted ? solids.find((e) => e.id === wanted.solid) : picked.length === 1 ? picked[0] : solids.length === 1 ? solids[0] : undefined;
  if (known?.shape.hollow) { yield* change(ctx, known, wanted?.t); return; }
  if (!solids.length) { ctx.print('Model nie ma brył z dokładnym kształtem. Utwórz bryłę albo wczytaj ją ze STEP'); return; }
  ctx.ui('space-open');
  let t = (ctx.vars['shell'] as number) ?? 2;
  let chosen: FaceRef[] = [];
  const shown = () => formatNumber(t, 4).replace('.', ',');
  for (;;) {
    const a = yield { kind: 'face', prompt: `Wskaż ściany do otwarcia w 3D (grubość ${shown()}${chosen.length ? `, wybrano ${chosen.length}` : ''})`, chosen, base: null, keywords: [{ key: 'G', label: 'Grubość' }] };
    if (a.t === 'enter') break;
    if (a.t === 'number') t = a.n;
    else if (a.t === 'face') {
      if (a.e.shape.hollow) { yield* change(ctx, a.e); return; }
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
  let least: number | undefined;
  for (const id of new Set(chosen.map((c) => c.id))) {
    const e = doc.entities.get(id) as SolidEnt;
    const shape = (yield* compute(ctx, 'Wydrążam bryłę', { op: 'shell', a: placed(e), faces: chosen.filter((c) => c.id === id).map((c) => c.i), t }, (r) => { if (r.least !== undefined) least = Math.min(least ?? Infinity, r.least); }))?.[0];
    if (!shape) return;
    before += e.shape.volume ?? 0;
    after += shape.volume ?? 0;
    lost += Math.max(0, (e.shape.features?.length ?? 0) - (shape.features?.length ?? 0));
    ready.push({ ...e, shape });
  }
  for (const e of ready) ctx.tx.replace(e);
  if (ready.length) ctx.print(`${ready.length > 1 ? `Wydrążono bryły (${ready.length})` : 'Wydrążono bryłę'}: ścianka ${shown()}${before > 0 ? `, zostało ${Math.max(1, Math.round((after / before) * 100))}% materiału` : ''}${lost ? `. Otwory i nadlewy, których już nie ma: ${lost}` : ''}${thinAt(least)}`);
}

export const SHELLS: readonly CommandDef[] = [{ name: 'SHELL', label: 'Skorupa', aliases: ['SKORUPA', 'WYDRAZ'], run: inModel(shell) }];

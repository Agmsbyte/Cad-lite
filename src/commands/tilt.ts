import { formatNumber } from '../document/dimension';
import { faceNormal } from '../document/faces';
import { dot3 } from '../document/looks';
import type { Entity, SolidEnt } from '../document/types';
import { DEG } from '../geometry/vec';
import { type Answer, type Ask, type CommandContext, type CommandDef, type FaceRef, type Script, askEntity, askNumber } from '../interaction/command';
import type { Job, JobResult } from '../kernel/protocol';
import { inModel, placed } from './solids';

const MOST = 60;
const same = (a: FaceRef, b: FaceRef) => a.id === b.id && a.i === b.i;

function* tilt(ctx: CommandContext): Script {
  const { doc } = ctx;
  const usable = (e: Entity): e is SolidEnt => e.type === 'solid' && !!e.shape.brep && doc.isEditable(e);
  const solids = [...doc.entities.values()].filter(usable);
  if (!solids.length) { ctx.print('Model nie ma brył z dokładnym kształtem. Utwórz bryłę albo wczytaj ją ze STEP'); return; }
  ctx.ui('space-open');
  let angle = (ctx.vars['tilt'] as number) ?? 3;
  let chosen: FaceRef[] = [];
  let base: FaceRef | null = null;
  const shown = () => `${formatNumber(angle, 4).replace('.', ',')}°`;
  const take = (n: number) => { if (n > 0 && n <= MOST) ctx.vars['tilt'] = angle = n; else ctx.print(`Kąt pochylenia musi być większy od zera i mieć najwyżej ${MOST}°`); };
  const from = (id: number) => (base?.id === id ? { base: base.i } : {});
  /** Kierunek od podstawy w głąb bryły, w układzie kształtu. */
  const upOf = (e: SolidEnt) => {
    const n = base?.id === e.id ? faceNormal(e.shape, base.i) : null;
    const l = Math.hypot(e.m[2], e.m[5], e.m[8]);
    return n ? { x: 0 - n.x, y: 0 - n.y, z: 0 - n.z } : { x: e.m[2] / l, y: e.m[5] / l, z: e.m[8] / l };
  };
  function* solve(what: string, job: Job): Generator<Ask, JobResult | null, Answer> {
    const task = ctx.solve(job);
    const a = yield { kind: 'wait', prompt: what, task };
    if (a.t === 'done') return a.result;
    if (a.t === 'failed') ctx.print(a.message);
    return null;
  }

  for (;;) {
    const a = yield {
      kind: 'face', prompt: `Wskaż ściany w 3D (kąt ${shown()}${chosen.length ? `, wybrano ${chosen.length}` : ''})`, chosen, base,
      keywords: [{ key: 'K', label: 'Kąt' }, { key: 'P', label: 'Podstawa' }, { key: 'W', label: 'Wszystkie' }],
    };
    if (a.t === 'enter') break;
    if (a.t === 'number') take(a.n);
    else if (a.t === 'face') {
      const f: FaceRef = { id: a.e.id, i: a.i };
      const n = faceNormal(a.e.shape, a.i);
      if (chosen.some((c) => same(c, f))) chosen = chosen.filter((c) => !same(c, f));
      else if (n && Math.abs(dot3(n, upOf(a.e))) > 1 - 1e-6) ctx.print('Ta ściana leży równolegle do podstawy i nie ma czego pochylać. Wskaż ściany boczne');
      else chosen = [...chosen, f];
    } else if (a.t === 'key' && a.key === 'K') {
      const n = yield* askNumber('Kąt pochylenia w stopniach', { def: angle, positive: true });
      if (typeof n === 'number') take(n);
    } else if (a.t === 'key' && a.key === 'P') {
      const b: Answer = yield { kind: 'face', prompt: 'Podstawa: ściana, na której wymiary zostają (Enter = spód bryły)', chosen: [], base };
      if (b.t === 'enter') base = null;
      if (b.t !== 'face') continue;
      if (faceNormal(b.e.shape, b.i)) { base = { id: b.e.id, i: b.i }; chosen = chosen.filter((c) => !same(c, base!)); } else ctx.print('Podstawą może być tylko płaska ściana');
    } else if (a.t === 'key') {
      const hit = solids.length === 1 ? { e: solids[0]! } : yield* askEntity('Bryła, której wszystkie boczne ściany pochylić', { accept: usable });
      if (!hit || typeof hit === 'string' || hit.e.type !== 'solid') continue;
      const { id } = hit.e;
      const got = yield* solve('Szukam ścian', { op: 'walls', a: placed(hit.e), ...from(id) });
      if (!got) continue;
      if (got.faces?.length) chosen = [...chosen.filter((c) => c.id !== id), ...got.faces.map((i) => ({ id, i }))];
      else ctx.print('Ta bryła nie ma ścian prostopadłych do podstawy. Wskaż ściany pojedynczo albo wybierz inną podstawę');
    }
  }

  // Wyniki trafiają do rysunku dopiero, gdy udały się wszystkie.
  const ready: SolidEnt[] = [];
  let lost = 0;
  for (const id of new Set(chosen.map((c) => c.id))) {
    const e = doc.entities.get(id) as SolidEnt;
    const got = yield* solve('Pochylam ściany', { op: 'draft', a: placed(e), faces: chosen.filter((c) => c.id === id).map((c) => c.i), angle: angle * DEG, ...from(id) });
    const shape = got?.shapes?.[0];
    if (!shape) return;
    lost += Math.max(0, (e.shape.features?.length ?? 0) - (shape.features?.length ?? 0));
    ready.push({ ...e, shape });
  }
  for (const e of ready) ctx.tx.replace(e);
  if (ready.length) ctx.print(`Pochylono ściany: ${chosen.length}, kąt ${shown()}${lost ? `. Otwory i nadlewy, które straciły swój kształt i są już zwykłym materiałem: ${lost}` : ''}`);
}

export const TILTS: readonly CommandDef[] = [{ name: 'DRAFTFACE', label: 'Pochyl ściany', aliases: ['POCHYL', 'DRAFT'], run: inModel(tilt) }];

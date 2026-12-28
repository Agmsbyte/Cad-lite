import { formatNumber } from '../document/dimension';
import { gatesOf } from '../document/hollow';
import { SCREWS } from '../document/screws';
import { box3 } from '../document/solid';
import { type Entity, type Feature, type SolidEnt, UNIT_MM } from '../document/types';
import { type Answer, type Ask, type CommandContext, type CommandDef, type Script, askObjects } from '../interaction/command';
import type { Bolts, HoleSpec } from '../kernel/protocol';
import { compute, inModel, placed } from './solids';

/** Skręcenie ustalone w oknie, w milimetrach. count = null stawia śruby w narożach. */
export interface BoltPlan { readonly size: string; readonly head: '' | 'bore' | 'sink'; readonly post: number; readonly count: number | null }
let held: BoltPlan | null = null;
export const holdBolts = (p: BoltPlan | null): void => { held = p; };

/** Wymiary z norm dla wybranej śruby, w jednostkach rysunku; mm to milimetry w jednej jednostce. */
export function boltsOf(plan: BoltPlan, mm: number): Bolts {
  const s = SCREWS.find((x) => x.name === plan.size)!;
  const length = s.d * 2.5;
  const run = s.pitch * 5;
  const head: HoleSpec['head'] = plan.head === 'bore' && s.bore ? { kind: 'bore', d: s.bore[0] / mm, depth: s.bore[1] / mm } : plan.head === 'sink' && s.sink ? { kind: 'sink', d: s.sink / mm, depth: (s.sink - s.clear[1]) / 2 / mm } : undefined;
  return {
    post: plan.post / mm, run: run / mm, count: plan.count,
    tap: { d: s.drill / mm, depth: (length + run) / mm, thread: { name: s.name, d: s.d / mm, core: s.drill / mm, length: length / mm } },
    hole: { d: s.clear[1] / mm, depth: null, ...(head && { head }) },
  };
}

/** Długości śrub z typoszeregu. */
const LENGTHS = [4, 5, 6, 8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 60];
/** Najdłuższa śruba, która nie oprze się o koniec gwintu; plate i thread w milimetrach. */
export function screwLength(plate: number, thread: number, head: Feature['head'], mm: number): number | null {
  // Śrubę wpuszczaną mierzy się razem z łbem, a łeb walcowy leży na dnie pogłębienia.
  const grip = plate - (head?.kind === 'bore' ? head.depth * mm : 0);
  return LENGTHS.filter((l) => l <= grip + thread + 1e-6 && l > grip + thread * 0.4).at(-1) ?? null;
}

type Pair = { shell: SolidEnt; lid: SolidEnt };
/** Skorupa i jej pokrywa: zaznaczone albo jedyne pasujące. 'lid' znaczy, że skorupa nie ma jeszcze pokrywy. */
export function boltPair(solids: readonly SolidEnt[], picked: readonly Entity[]): Pair | 'lid' | null {
  const ready = (e: SolidEnt) => gatesOf(e.shape) > 0;
  const chosen = picked.filter((e): e is SolidEnt => e.type === 'solid' && solids.includes(e));
  const ordered = (l: readonly SolidEnt[]): Pair | null => {
    if (l.length !== 2) return null;
    const shells = l.filter(ready);
    // Gdy żadna bryła nie pamięta wnętrza, skorupą jest ta wyższa, czyli o większym pudełku.
    const bulk = (e: SolidEnt) => { const b = box3(e); return (b.maxX - b.minX) * (b.maxY - b.minY) * (b.maxZ - b.minZ); };
    const shell = shells.length === 1 ? shells[0]! : l.reduce((x, y) => (bulk(y) > bulk(x) ? y : x));
    return { shell, lid: l.find((e) => e !== shell)! };
  };
  if (chosen.length === 2) return ordered(chosen);
  if (chosen.length > 2) return null;
  // Pokrywa zrobiona komendą stoi w tym samym układzie co skorupa.
  const mates = (e: SolidEnt) => solids.filter((x) => x !== e && !x.shape.hollow && x.m.every((n, i) => Math.abs(n - e.m[i]!) < 1e-9));
  const shells = solids.filter((e) => ready(e) && (!chosen.length || chosen[0] === e || mates(e).includes(chosen[0]!)));
  if (shells.length !== 1) return ordered(solids);
  const lids = mates(shells[0]!).filter((x) => !chosen.length || chosen[0] === shells[0] || chosen[0] === x);
  if (lids.length === 1) return { shell: shells[0]!, lid: lids[0]! };
  return ordered(solids) ?? (solids.length === 1 ? 'lid' : null);
}

const NO_LID = 'Ta skorupa nie ma jeszcze pokrywy. Zrób ją najpierw komendą POKRYWA';
const solidsOf = (ctx: CommandContext): SolidEnt[] => [...ctx.doc.entities.values()].filter((e): e is SolidEnt => e.type === 'solid' && !!e.shape.brep && ctx.doc.isVisible(e));

function* bolt(ctx: CommandContext): Script {
  const { doc } = ctx;
  const plan = held;
  held = null;
  const solids = solidsOf(ctx);
  if (!solids.length) { ctx.print('Model nie ma brył z dokładnym kształtem. Zrób skorupę komendą SKORUPA, a do niej pokrywę komendą POKRYWA'); return; }
  let pair = boltPair(solids, ctx.selection.entities);
  if (pair === 'lid') { ctx.print(NO_LID); return; }
  if (!plan) { ctx.ui('bolt'); return; }
  while (!pair) {
    const list: Entity[] = yield* askObjects(ctx, 'Zaznacz skorupę i jej pokrywę, potem Enter') as Generator<Ask, Entity[], Answer>;
    if (!list.length) return;
    const next = boltPair(solids, list);
    if (next && next !== 'lid' && list.length === 2) pair = next;
    else ctx.print('Potrzebne są dokładnie dwie bryły: skorupa i jej pokrywa');
  }
  const mm = UNIT_MM[doc.modelSettings.units];
  const { shell, lid } = pair;
  const made = yield* compute(ctx, 'Skręcam pokrywę', { op: 'bolt', a: placed(shell), b: placed(lid), ...boltsOf(plan, mm) });
  if (!made || made.length !== 2) return;
  const [a, b] = made as [typeof shell.shape, typeof lid.shape];
  ctx.tx.replace({ ...shell, shape: a });
  ctx.tx.replace({ ...lid, shape: b });
  const n = (x: number) => formatNumber(x, 2).replace('.', ',');
  const count = (a.features ?? []).length - (shell.shape.features ?? []).length;
  const size = (e: SolidEnt) => Math.hypot(e.m[0], e.m[1], e.m[2]) * mm;
  const [tap, hole] = [a.features!.filter((f) => f.thread).at(-1)!, b.features!.filter((f) => f.kind === 'hole').at(-1)!];
  const long = hole.reach === undefined ? null : screwLength(hole.reach * size(lid), (tap.thread!.length ?? 0) * size(shell), hole.head, size(lid));
  ctx.print(`Skręcono pokrywę: ${count / 2}× ${plan.size}, słupki Ø${n(plan.post)}${long ? `. Pasują śruby ${plan.size}×${long}` : ''}`);
}

export const BOLTS: readonly CommandDef[] = [{ name: 'BOLT', label: 'Skręcanie pokrywy', aliases: ['SKRECANIE', 'SKRĘCANIE'], run: inModel(bolt) }];

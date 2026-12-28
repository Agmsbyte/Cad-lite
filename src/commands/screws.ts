import { type Joint, type JointPart, type ScrewWish, jointsOf, placeOf, screwFor } from '../document/joints';
import { screwText } from '../document/screws';
import { type Entity, type EntityId, type ScrewMark, type Shape, type SolidEnt, UNIT_MM } from '../document/types';
import { type Mat3D, invert3, mul3 } from '../geometry/mat3d';
import type { Answer, Ask, CommandContext, CommandDef, Script } from '../interaction/command';
import { shellOf } from './lidFit';
import { compute, inModel } from './solids';

/** Zmiana wybrana w panelu śruby; dotyczy wszystkich takich samych śrub w tej samej części. length: null dobiera długość od nowa. */
export interface ScrewChange { readonly id: EntityId; readonly norm?: ScrewMark['norm']; readonly length?: number | null }
let held: ScrewChange | null = null;
export const holdScrew = (c: ScrewChange | null): void => { held = c; };

const sameMark = (a: ScrewMark, b: ScrewMark) => a.norm === b.norm && a.size === b.size && a.length === b.length;
const nameOf = (s: ScrewMark) => `${s.norm} ${screwText(s)}`;
type ScrewEnt = SolidEnt & { readonly shape: Shape & { readonly screw: ScrewMark } };
export const isScrew = (e: Entity | undefined): e is ScrewEnt => e?.type === 'solid' && !!e.shape.screw;

/** Miejsca na śruby. Pokrywa odsunięta na bok jest sprawdzana na swojej skorupie, a śruby dostaje tam, gdzie stoi. */
export function placesIn(ctx: Pick<CommandContext, 'doc'>, changed: readonly SolidEnt[] = []): Joint[] {
  const { doc } = ctx;
  const fresh = new Map(changed.map((e) => [e.id, e]));
  const now = (e: SolidEnt): SolidEnt => fresh.get(e.id) ?? e;
  const solids = [...doc.entities.values()].filter((e): e is SolidEnt => e.type === 'solid' && !e.shape.screw && doc.isVisible(e)).map(now);
  const back = new Map<EntityId, Mat3D>();
  const parts = solids.map((e): JointPart => {
    const shell = e.shape.cover ? shellOf(doc, e) : null;
    if (!shell) return { id: e.id, shape: e.shape, m: e.m };
    const { m } = now(shell);
    back.set(e.id, mul3(e.m, invert3(m)));
    return { id: e.id, shape: e.shape, m };
  });
  const order = new Map(solids.map((e, i) => [e.id, i]));
  return jointsOf(parts, UNIT_MM[doc.modelSettings.units]).sort((a, b) => order.get(a.head)! - order.get(b.head)!).map((j) => {
    const x = back.get(j.head);
    if (!x) return j;
    const turn = (d: Joint['dir']) => { const [ox, oy, oz] = [x[9], x[10], x[11]]; const p = move(x, d); const q = { x: p.x - ox, y: p.y - oy, z: p.z - oz }; const l = Math.hypot(q.x, q.y, q.z); return { x: q.x / l, y: q.y / l, z: q.z / l }; };
    return { ...j, at: move(x, j.at), dir: turn(j.dir) };
  });
}
const move = (m: Mat3D, p: Joint['at']) => ({ x: m[0] * p.x + m[3] * p.y + m[6] * p.z + m[9], y: m[1] * p.x + m[4] * p.y + m[7] * p.z + m[10], z: m[2] * p.x + m[5] * p.y + m[8] * p.z + m[11] });

/** Co zrobić ze śrubami; do rysunku trafia razem z resztą zmian. */
export interface ScrewPlan {
  readonly put: readonly { readonly old: ScrewEnt | null; readonly part: EntityId; readonly shape: Shape; readonly m: Mat3D; readonly length?: number }[];
  readonly erase: readonly ScrewEnt[]; /** Miejsca, do których nie pasuje żadna śruba z typoszeregu. */ readonly skipped: number;
}
const away = (e: SolidEnt, j: Joint) => Math.hypot(e.m[9] - j.at.x, e.m[10] - j.at.y, e.m[11] - j.at.z);

/** Dobiera śruby do miejsc. Śruba, która już jest, zostaje tą samą bryłą, żeby rzuty i odnośniki się jej trzymały. */
function* planned(ctx: CommandContext, joints: readonly Joint[], existing: readonly ScrewEnt[], wish: (e: ScrewEnt | null) => ScrewWish, all: boolean): Generator<Ask, ScrewPlan | null, Answer> {
  const mm = UNIT_MM[ctx.doc.modelSettings.units];
  const free = new Set(existing);
  // Najpierw pary najbliższe sobie: po zmianie ścianki śruby przesuwają się tylko trochę.
  const pairs = joints.flatMap((j, i) => existing.filter((e) => e.fastens?.part === j.head).map((e) => ({ i, e, d: away(e, j) }))).sort((a, b) => a.d - b.d);
  const found = new Map<number, ScrewEnt>();
  for (const { i, e } of pairs) if (!found.has(i) && free.has(e)) { found.set(i, e); free.delete(e); }
  const shapes = new Map<string, Shape>();
  for (const e of ctx.doc.entities.values()) if (isScrew(e)) shapes.set(nameOf(e.shape.screw), e.shape);
  const put: { old: ScrewEnt | null; part: EntityId; shape: Shape; m: Mat3D; length?: number }[] = [];
  let skipped = 0;
  for (const [i, j] of joints.entries()) {
    const old = found.get(i) ?? null;
    if (!old && !all) continue;
    const w = wish(old);
    const mark = screwFor(j, mm, w);
    if (!mark) { skipped++; if (old) free.add(old); continue; }
    let shape = shapes.get(nameOf(mark));
    if (!shape) {
      shape = (yield* compute(ctx, `Robię śrubę ${screwText(mark)}`, { op: 'screw', mark, k: 1 / mm }))?.[0];
      if (!shape) return null;
      shapes.set(nameOf(mark), shape);
    }
    put.push({ old, part: j.head, shape, m: placeOf(j), ...(w.length !== undefined && w.length === mark.length && { length: w.length }) });
  }
  return { put, erase: [...free], skipped };
}

const kept = (e: ScrewEnt | null): ScrewWish => (e ? { norm: e.shape.screw.norm, length: e.fastens?.length } : {});
/** Śruby po zmianie części, które spinają. Tam, gdzie ktoś usunął część śrub, brakujące nie wracają. */
export function* followScrews(ctx: CommandContext, changed: readonly SolidEnt[]): Generator<Ask, ScrewPlan | null, Answer> {
  const ids = new Set(changed.map((e) => e.id));
  const mine = [...ctx.doc.entities.values()].filter(isScrew).filter((e) => e.fastens && ids.has(e.fastens.part));
  if (!mine.length) return null;
  const heads = new Set(mine.map((e) => e.fastens!.part));
  const before = placesIn(ctx).filter((j) => heads.has(j.head)).length;
  return yield* planned(ctx, placesIn(ctx, changed).filter((j) => heads.has(j.head)), mine, kept, mine.length >= before);
}

const still = (a: Mat3D, b: Mat3D) => a.every((x, i) => Math.abs(x - b[i]!) < 1e-7);
/** Wprowadza śruby do rysunku; zwraca, czy coś się zmieniło. Nowe pokazują się też na rzutach, które wymieniają bryły po kolei. */
export function applyScrews(ctx: CommandContext, plan: ScrewPlan): boolean {
  const { doc, tx } = ctx;
  let touched = plan.erase.length > 0;
  for (const e of plan.erase) tx.erase(e.id);
  const added = new Map<EntityId, EntityId[]>();
  for (const p of plan.put) {
    const fastens = { part: p.part, ...(p.length !== undefined && { length: p.length }) };
    if (p.old) {
      if (p.old.shape === p.shape && still(p.old.m, p.m) && JSON.stringify(p.old.fastens) === JSON.stringify(fastens)) continue;
      tx.replace({ ...p.old, shape: p.shape, m: still(p.old.m, p.m) ? p.old.m : p.m, fastens });
    } else {
      const { layer } = doc.entities.get(p.part)!;
      const e = tx.add({ type: 'solid', shape: p.shape, m: p.m, fastens, layer });
      added.set(p.part, [...(added.get(p.part) ?? []), e.id]);
    }
    touched = true;
  }
  if (added.size) for (const l of doc.layoutList) for (const e of [...doc.entitiesOf(l.id).values()]) {
    if (e.type !== 'view' || !e.sources) continue;
    const more = [...added].flatMap(([part, list]) => (e.sources!.includes(part) ? list : []));
    if (more.length) tx.replace({ ...e, sources: [...e.sources, ...more] });
  }
  return touched;
}

const listed = (marks: readonly ScrewMark[]) => { const n = new Map<string, number>(); for (const m of marks) n.set(nameOf(m), (n.get(nameOf(m)) ?? 0) + 1); return [...n].map(([k, c]) => `${c}× ${k}`).join(', '); };
/** Dopisek, gdy po zmianie części śruby są inne niż były. */
export function followText(plan: ScrewPlan | null): string {
  if (!plan) return '';
  const next = [...new Set(plan.put.filter((p) => p.old && !sameMark(p.old.shape.screw, p.shape.screw!)).map((p) => screwText(p.shape.screw!)))];
  return `${next.length ? `. Wstawione śruby to teraz ${next.join(', ')}` : ''}${plan.erase.length ? `. Usunięto śruby, które już do niczego nie pasują: ${plan.erase.length}` : ''}`;
}

function* screws(ctx: CommandContext): Script {
  const { doc } = ctx;
  const change = held;
  held = null;
  const existing = [...doc.entities.values()].filter(isScrew).filter((e) => doc.isEditable(e));
  const target = change ? existing.find((e) => e.id === change.id) : undefined;
  if (change && !target) return;
  const picked = new Set(ctx.selection.entities.filter((e) => e.type === 'solid').map((e) => (isScrew(e) ? e.fastens?.part ?? e.id : e.id)));
  const all = placesIn(ctx);
  // Zaznaczone bryły zawężają wybór do połączeń, w których biorą udział.
  const joints = target ? all.filter((j) => j.head === target.fastens?.part) : picked.size ? all.filter((j) => picked.has(j.head) || picked.has(j.tap)) : all;
  const heads = new Set(joints.map((j) => j.head));
  if (target && !joints.length) { ctx.print('Tej śruby nic już nie trzyma: nie ma otworu, w którym siedziała'); return; }
  const mine = existing.filter((e) => e.fastens && (heads.has(e.fastens.part) || (!picked.size && !target)));
  if (!joints.length && !mine.length) { ctx.print('Nie ma miejsc na śruby. Potrzebny jest otwór przelotowy jednej bryły w osi gwintu drugiej, na przykład po komendzie SKRECANIE'); return; }
  const wish = (e: ScrewEnt | null): ScrewWish => {
    if (!target || !e || !sameMark(e.shape.screw, target.shape.screw)) return kept(e);
    return { norm: change!.norm ?? e.shape.screw.norm, length: change!.length === undefined ? e.fastens?.length : change!.length ?? undefined };
  };
  const plan = yield* planned(ctx, joints, mine, wish, !target);
  if (!plan) return;
  const left = plan.skipped ? `. Pominięte miejsca, do których nie pasuje żadna śruba z typoszeregu: ${plan.skipped}` : '';
  const touched = applyScrews(ctx, plan);
  const marks = plan.put.map((p) => p.shape.screw!);
  if (!marks.length) { ctx.print(plan.erase.length ? `Usunięto śruby, które do niczego nie pasują: ${plan.erase.length}` : `Do tych otworów nie pasuje żadna śruba z typoszeregu`); return; }
  if (target) { const now = plan.put.find((p) => p.old?.id === target.id)?.shape.screw ?? marks[0]!; ctx.print(touched ? `Zmieniono śruby: ${listed(marks)}` : `Śruba ${nameOf(now)} zostaje: innej nie da się tu użyć`); return; }
  ctx.print(touched ? `Wstawiono śruby: ${listed(marks)}${left}` : `Śruby są już na swoich miejscach${left}`);
}

export const SCREW_COMMANDS: readonly CommandDef[] = [{ name: 'SCREWS', label: 'Śruby', aliases: ['SRUBY', 'ŚRUBY', 'WSTAWSRUBY'], run: inModel(screws) }];

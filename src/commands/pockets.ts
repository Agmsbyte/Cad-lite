import { describeHole } from '../document/features';
import { type Key, hubLap, keyFor } from '../document/keys';
import { type Frame, LOOKS, dot3, frameOf, project, unproject } from '../document/looks';
import { firstHit } from '../document/pierce';
import { asFeature, hubAt, outlineAt } from '../document/pocket';
import { beneath } from '../document/profile';
import { FLAT, type ViewMap } from '../document/projection';
import { MODEL, type Draft, type Feature, type SolidEnt, UNIT_MM } from '../document/types';
import { viewUnder, viewsOf } from '../document/viewSet';
import { type Vec3, apply3 } from '../geometry/mat3d';
import { type Vec, angleOf, dist, polar, v } from '../geometry/vec';
import { type Answer, type Ask, type CommandContext, type CommandDef, type Script, askNumber, askPoint } from '../interaction/command';
import { curveToDraft } from '../document/entity';
import type { Cylinder, HoleSpec } from '../kernel/protocol';
import { aim, inUnits, offsetFrom, slotOf } from './holes';
import { type ShapePlan, millShape } from './pocketShape';
import type { RibPlan } from './ribs';
import { compute, placed } from './solids';

/**
 * Kieszeń ustalona w oknie, w milimetrach. Wymiary wpustu, których brakuje (null), dobiera się do średnicy wskazanego wałka albo otworu:
 * b to szerokość, a t głębokość rowka w wałku albo w piaście.
 */
export type PocketPlan =
  | { readonly kind: 'free'; readonly spec: HoleSpec }
  | { readonly kind: 'key'; readonly b: number | null; readonly t: number | null; readonly length: number }
  | { readonly kind: 'hub'; readonly b: number | null; readonly t: number | null }
  | ShapePlan
  | RibPlan;
let held: PocketPlan | null = null;
export const holdPocket = (p: PocketPlan | null): void => { held = p; };
export const takePocket = (): PocketPlan | null => { const p = held; held = null; return p; };

/** Walec bryły w układzie rysunku; d to kierunek osi. */
export interface Barrel { readonly solid: SolidEnt; readonly a: Vec3; readonly d: Vec3; readonly long: number; readonly r: number; readonly inner: boolean }
/** Miejsce rowka: punkt nad jego środkiem, kierunek długości i wymiary w jednostkach rysunku. */
interface Spot { readonly solid: SolidEnt; readonly p: Vec3; readonly dir: Vec3; readonly u: Vec3; readonly spec: HoleSpec }

const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const walk = (p: Vec3, d: Vec3, t: number): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });

const MOST = 40;
/** Walce wszystkich brył, w których da się frezować. */
export function* barrels(ctx: CommandContext, only?: number): Generator<Ask, Barrel[] | null, Answer> {
  const { doc } = ctx;
  const list = [...doc.entitiesOf(MODEL).values()].filter((e): e is SolidEnt => e.type === 'solid' && !!e.shape.brep && doc.isVisible(e) && (only === undefined ? doc.isEditable(e) : e.id === only)).slice(0, MOST);
  const out: Barrel[] = [];
  for (const e of list) {
    const r = yield { kind: 'wait', prompt: 'Szukam wałków i otworów', task: ctx.solve({ op: 'cylinders', a: placed(e) }) };
    if (r.t !== 'done') { if (r.t === 'failed') ctx.print(r.message); return null; }
    const k = Math.hypot(e.m[0], e.m[1], e.m[2]);
    out.push(...(r.result.cylinders ?? []).map((c: Cylinder): Barrel => {
      const [a, b] = [apply3(e.m, c.a.x, c.a.y, c.a.z), apply3(e.m, c.b.x, c.b.y, c.b.z)];
      const long = Math.hypot(...Object.values(minus(b, a)));
      return { solid: e, a, d: { x: (b.x - a.x) / long, y: (b.y - a.y) / long, z: (b.z - a.z) / long }, long, r: c.r * k, inner: c.inner };
    }));
  }
  return out;
}

function* mill(ctx: CommandContext): Script {
  const { doc } = ctx;
  if (!held) { ctx.ui('pocket'); return; }
  const plan = held;
  held = null;
  if (plan.kind === 'shape') { const { boss: _, ...pocket } = plan; yield* millShape(ctx, pocket); return; }
  const mm = UNIT_MM[doc.modelSettings.units];
  if (doc.layout) { if (!viewsOf(doc, doc.active).length) { ctx.print('Na tym arkuszu nie ma rzutów brył. Frezuj w modelu albo wstaw rzuty'); return; } } else ctx.ui('flat');
  const all = yield* barrels(ctx);
  if (!all) return;
  const say = (s: HoleSpec) => describeHole(asFeature(s), mm, doc.modelSettings.comma ? ',' : '.');
  const place = (p: Vec): { map: ViewMap; frame: Frame; free: boolean } => {
    const view = doc.layout ? viewUnder(doc, [p], beneath) : null;
    return view ? { map: doc.views.map(view), frame: frameOf(view), free: view.look !== 'iso' } : { map: FLAT, frame: LOOKS.top, free: !doc.layout };
  };
  /** Kąt długości na rysunku; null = wzdłuż wałka, a na płaskiej ścianie w prawo. */
  let turn: number | null = null;

  /** Rowek w wałku albo kieszeń w dowolnej ścianie. Napis = dlaczego się nie da. */
  const onBody = (at: Vec): Spot | string => {
    const hit = aim(ctx, at);
    if (typeof hit === 'string') return hit;
    const { frame } = place(at);
    const top = firstHit(hit.solid, hit.p, hit.dir);
    const on = top === null ? hit.p : walk(hit.p, hit.dir, top);
    // Wałek leżący pod wskazanym miejscem: rowek staje na jego osi i biegnie wzdłuż niej.
    const shaft = all.filter((b) => b.solid.id === hit.solid.id && !b.inner && Math.abs(dot3(b.d, hit.dir)) < 1e-6).map((b) => { const t = dot3(minus(on, b.a), b.d); const foot = walk(b.a, b.d, t); return { b, t, foot, gap: Math.abs(Math.hypot(...Object.values(minus(on, foot))) - b.r) }; })
      .filter((x) => x.gap < x.b.r * 1e-2 && x.t > -x.b.r * 1e-3 && x.t < x.b.long + x.b.r * 1e-3).sort((x, y) => x.gap - y.gap)[0];
    let spec: HoleSpec;
    if (plan.kind === 'key') {
      const key: Key | null = plan.b === null ? (shaft ? keyFor(shaft.b.r * 2 * mm) : null) : null;
      if (plan.b === null && !shaft) return 'Wymiary wpustu dobierają się do średnicy, więc wskaż wałek z boku. Na innej ścianie wybierz wymiary w oknie';
      if (plan.b === null && !key) return `Dla wałka Ø${Number((shaft!.b.r * 2 * mm).toFixed(2)).toString().replace('.', ',')} norma nie podaje wpustu (obejmuje średnice 6–130 mm). Wybierz wymiary w oknie`;
      const b = plan.b ?? key!.b;
      spec = inUnits({ d: b, depth: plan.t ?? key!.t1, slot: { length: plan.length, r: b / 2, use: 'key' } }, 1 / mm);
    } else spec = inUnits((plan as Extract<PocketPlan, { kind: 'free' }>).spec, 1 / mm);
    // Cienki walec to zaokrąglona krawędź, a nie wałek.
    const lying = shaft && shaft.b.r * 2 > spec.d ? shaft : null;
    const flat = unproject(frame, polar(v(0, 0), turn ?? 0, 1));
    return { solid: hit.solid, dir: hit.dir, u: lying && turn === null ? lying.b.d : flat, p: lying ? walk(lying.foot, hit.dir, -lying.b.r * 2) : on, spec };
  };
  /** Rowek w piaście: wskazuje się otwór widziany od czoła, a rowek staje u góry albo pod podanym kątem. */
  const inHub = (at: Vec): Spot | string => {
    const { map, frame, free } = place(at);
    if (!free) return 'Rowek w piaście wskazuje się na rzucie, na którym otwór jest okrągły';
    const q = map.toPlane(at);
    const bore = all.filter((b) => b.inner && Math.abs(dot3(b.d, frame.back)) > 1 - 1e-6 && doc.isEditable(b.solid)).map((b) => ({ b, away: dist(project(frame, b.a), q) })).filter((x) => x.away < x.b.r * 1.3).sort((x, y) => x.b.r - y.b.r)[0]?.b;
    if (!bore) return 'W tym miejscu nie ma otworu piasty. Wskaż otwór widziany od czoła';
    const key = keyFor(bore.r * 2 * mm);
    const own = plan as Extract<PocketPlan, { kind: 'hub' }>;
    if (own.b === null && !key) return 'Dla tej średnicy otworu norma nie podaje wpustu (obejmuje 6–130 mm). Wybierz wymiary w oknie';
    const [b, t] = [(own.b ?? key!.b) / mm, (own.t ?? key!.t2) / mm];
    const lap = hubLap(bore.r, b);
    if (b >= bore.r * 2 || !(t > lap)) return 'Ten rowek jest za szeroki albo za płytki do tego otworu';
    const u = unproject(frame, polar(v(0, 0), turn ?? Math.PI / 2, 1));
    const { back } = frame;
    const top = dot3(bore.a, back) > dot3(walk(bore.a, bore.d, bore.long), back) ? bore.a : walk(bore.a, bore.d, bore.long);
    const { at: p, slot } = hubAt(walk(top, back, bore.r), u, bore.r, b, t);
    return { solid: bore.solid, dir: { x: -back.x + 0, y: -back.y + 0, z: -back.z + 0 }, u, p, spec: { d: b, depth: null, slot: slotOf(slot) } };
  };
  const resolve = plan.kind === 'hub' ? inHub : onBody;
  const draw = (s: Spot, at: Vec): Draft[] => {
    const { map, frame } = place(at);
    const f = { ...asFeature(s.spec), at: s.p, dir: s.dir, slot: { ...s.spec.slot!, u: s.u } } as Feature;
    const c = map.toPaper(project(frame, s.p));
    const [u, k] = [project(frame, s.u), map.k];
    return outlineAt({ ...f, d: f.d * k, slot: { ...f.slot!, length: f.slot!.length * k, r: f.slot!.r * k } }, c, polar(v(0, 0), angleOf(u), 1)).map(curveToDraft);
  };

  const spots: { at: Vec; spot: Spot }[] = [];
  const what = plan.kind === 'hub' ? 'Otwór piasty' : plan.kind === 'key' && plan.b === null ? 'Miejsce na wałku' : 'Środek kieszeni';
  for (;;) {
    const p: Vec | string | null = yield* askPoint(`${what}${spots.length ? `, wskazano ${spots.length}` : ''}`, {
      preview: (q) => { const s = resolve(q); return [...spots.flatMap((x) => draw(x.spot, x.at)), ...(typeof s === 'string' ? [] : draw(s, q))]; },
      keywords: [...(plan.kind === 'hub' ? [] : [{ key: 'O', label: 'Odległość od punktu' }]), { key: 'A', label: 'Kąt' }],
    });
    if (p === null) break;
    if (p === 'A') { const a: number | string | null = yield* askNumber('Kąt długości w stopniach', { def: turn ?? (plan.kind === 'hub' ? Math.PI / 2 : 0), angle: true }); if (typeof a === 'number') turn = a; continue; }
    const at = typeof p === 'string' ? yield* offsetFrom(ctx, (q) => place(q).map) : p;
    if (!at) continue;
    const spot = resolve(at);
    if (typeof spot === 'string') { ctx.print(spot); continue; }
    if (spots.some((s) => s.spot.solid.id === spot.solid.id && Math.hypot(...Object.values(minus(s.spot.p, spot.p))) < 1e-9)) continue;
    spots.push({ at, spot });
  }
  if (!spots.length) return;
  // Silnik frezuje naraz jednakowe rowki w jednej bryle.
  const ready = new Map<number, SolidEnt>();
  const names = new Map<string, number>();
  const groups = new Map<string, Spot[]>();
  for (const { spot } of spots) { const key = `${spot.solid.id}|${JSON.stringify(spot.spec)}`; groups.set(key, [...(groups.get(key) ?? []), spot]); }
  for (const list of groups.values()) {
    const { solid, spec } = list[0]!;
    const e = ready.get(solid.id) ?? solid;
    const shapes = yield* compute(ctx, 'Frezuję', { op: 'hole', a: placed(e), spec, spots: list.map(({ p, dir, u }) => ({ p, dir, u })) });
    if (!shapes?.[0]) return;
    ready.set(solid.id, { ...e, shape: shapes[0] });
    names.set(say(spec), (names.get(say(spec)) ?? 0) + list.length);
  }
  for (const e of ready.values()) ctx.tx.replace(e);
  ctx.print(`Wyfrezowano: ${[...names].map(([t, n]) => (n > 1 ? `${n}× ${t}` : t)).join('; ')}`);
}

/** Nadlew bierze kształt zawsze z narysowanego obrysu. */
function* raise(ctx: CommandContext): Script {
  const plan = held;
  held = null;
  if (plan?.kind !== 'shape') { ctx.ui('boss'); return; }
  yield* millShape(ctx, { ...plan, boss: true });
}

export const POCKETS: readonly CommandDef[] = [
  { name: 'BOSS', label: 'Nadlew', aliases: ['NADLEW'], run: raise },
  { name: 'POCKET', label: 'Kieszeń', aliases: ['KIESZEN', 'KIESZEŃ', 'ROWEK', 'WPUST'], run: mill },
];

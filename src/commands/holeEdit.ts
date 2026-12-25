import type { Drawing } from '../document/document';
import { describeHole, moveFeature, sameBore, withIds } from '../document/features';
import type { HoleSeen } from '../document/holeNotes';
import { retie, setOf, untie } from '../document/holePattern';
import { hubLap, keyFor } from '../document/keys';
import { hubAt, hubDepth, hubReach, pocketLoops } from '../document/pocket';
import { LOOKS, dot3, frameOf, project, unproject } from '../document/looks';
import { FLAT } from '../document/projection';
import { coreOf, threadsFor } from '../document/screws';
import { type Draft, type EntityId, type Feature, MODEL, type SolidEnt, UNIT_MM } from '../document/types';
import { viewUnder, viewsOf } from '../document/viewSet';
import { type Vec3, invert3, scale3 } from '../geometry/mat3d';
import { type Vec, DEG, TAU, angleOf, polar, v } from '../geometry/vec';
import { type Answer, type Ask, type CommandContext, type CommandDef, type Script, askNumber, askPoint } from '../interaction/command';
import type { HoleSpec, HoleSpot } from '../kernel/protocol';
import { formatNumber } from '../document/dimension';
import { holeSeen, inUnits, offsetFrom, slotOf, specOfFeature, threadLength } from './holes';
import { compute, placed } from './solids';

/** Otwory jednej bryły; pierwszy numer to otwór wskazany, reszta to takie same. */
export interface HoleTarget { readonly solid: EntityId; readonly ids: readonly number[] }

/** Otwory wybrane w panelu, zanim ruszy polecenie. */
let chosen: HoleTarget | null = null;
export const chooseHoles = (t: HoleTarget | null): void => { chosen = t; pending = null; change = null; };
export const takeChosen = (): HoleTarget | null => { const t = chosen; chooseHoles(null); return t; };
/** Otwór, którego okno jest otwarte, i wymiary, które z niego wróciły. */
let pending: HoleTarget | null = null;
let change: { spec: HoleSpec; all: boolean } | null = null;
export const holdChange = (spec: HoleSpec, all: boolean): void => { change = { spec, all }; };

const mmOf = (doc: Drawing): number => UNIT_MM[doc.modelSettings.units];
export const say = (doc: Drawing, f: Feature): string => describeHole(f, mmOf(doc), doc.modelSettings.comma ? ',' : '.');
export const times = (n: number, text: string): string => (n > 1 ? `${n}× ${text}` : text);

/** Bryła i jej otwory o podanych numerach, w układzie rysunku. */
function found(doc: Drawing, t: HoleTarget): { e: SolidEnt; list: Feature[] } | null {
  const e = doc.entitiesOf(MODEL).get(t.solid);
  if (e?.type !== 'solid') return null;
  const all = withIds(e.shape.features ?? []);
  const list = t.ids.flatMap((id) => all.filter((f) => f.id === id).map((f) => moveFeature(f, e.m)));
  return list.length ? { e, list } : null;
}

/** Otwory, których okno jest otwarte; po odebraniu nikt na nie już nie czeka. */
export const takePending = (): HoleTarget | null => { const t = pending; pending = null; return t; };

/** Wymiary otworu, którego okno ma się otworzyć, w milimetrach. */
export function targetHole(doc: Drawing): { spec: HoleSpec; text: string; count: number } | null {
  const hit = pending && found(doc, pending);
  if (!hit) return null;
  const f = hit.list[0]!;
  return { spec: specOfFeature(moveFeature(f, scale3(mmOf(doc)))), text: times(hit.list.length, say(doc, f)), count: hit.list.length };
}

/** Powód, dla którego otworów tej bryły nie da się teraz zmienić, albo null. */
function locked(doc: Drawing, owner: EntityId): string | null {
  const e = doc.entitiesOf(MODEL).get(owner);
  if (e?.type === 'insert') return `Ten otwór jest w bloku „${e.block}”. Otwórz go komendą BEDIT i zmień otwór tam`;
  if (e?.type !== 'solid' || !doc.isEditable(e)) return 'Tej bryły nie można teraz zmienić: jej warstwa jest zablokowana albo leży poza edytowanym blokiem';
  return e.shape.brep ? null : 'Ta bryła jest samą siatką i jej otworów nie da się zmienić';
}

function hit(ctx: CommandContext, p: Vec): HoleSeen | string {
  const { doc } = ctx;
  const seen = holeSeen(ctx, p);
  return seen ? locked(doc, seen.owner) ?? seen : 'W tym miejscu nie ma otworu ani gwintu, który program zna. Jeśli widzisz tu otwór, wydaj polecenie ROZPOZNAJOTWORY';
}

export const ready = (ctx: CommandContext): boolean => {
  if (ctx.doc.layout && !viewsOf(ctx.doc, ctx.doc.active).length) { ctx.print('Na tym arkuszu nie ma rzutów brył'); return false; }
  if (!ctx.doc.layout) ctx.ui('flat');
  return true;
};

export function* pick(ctx: CommandContext, prompt: string): Generator<Ask, { seen: HoleSeen; at: Vec } | null, Answer> {
  for (;;) {
    const p = yield* askPoint(prompt, { preview: (q) => { const s = hit(ctx, q); return typeof s === 'string' ? [] : [...s.mark]; } });
    if (!p || typeof p === 'string') return null;
    const seen = hit(ctx, p);
    if (typeof seen !== 'string') return { seen, at: p };
    ctx.print(seen);
  }
}

/** Miejsce otworu w szyku; zostaje przy nim, gdy zmienia się jego rozmiar albo położenie. */
const tieOf = (f: Feature): Pick<Feature, 'pattern' | 'copy'> => ({ ...(f.pattern && { pattern: f.pattern }), ...(f.copy && { copy: f.copy }) });

/** Zmienia tylko opis walców, bez ruszania kształtu. */
function* relabel(ctx: CommandContext, e: SolidEnt, features: readonly Feature[]): Generator<Ask, boolean, Answer> {
  const { pos, idx } = e.shape;
  const r = yield { kind: 'wait', prompt: 'Mierzę otwory', task: ctx.solve({ op: 'survey', a: { ...placed(e), mesh: { pos, idx }, features } }) };
  if (r.t !== 'done') { ctx.print(r.t === 'failed' ? r.message : 'Przerwano'); return false; }
  const { features: _, ...shape } = e.shape;
  const list = r.result.features ?? [];
  ctx.tx.replace({ ...e, shape: { ...shape, ...(list.length && { features: list }) } });
  return true;
}

export function* rebuild(ctx: CommandContext, e: SolidEnt, spec: HoleSpec | undefined, spots: readonly HoleSpot[], drop: readonly number[] = [], keep = e.shape.features): Generator<Ask, boolean, Answer> {
  const shapes = yield* compute(ctx, 'Zmieniam otwory', { op: 'hole', a: { ...placed(e), ...(keep && { features: withIds(keep) }) }, ...(spec && { spec }), spots, ...(drop.length && { drop }) });
  if (!shapes?.[0]) return false;
  ctx.tx.replace({ ...e, shape: shapes[0] });
  return true;
}

// ── Zmiana ──────────────────────────────────────────────────────────────────

function* edit(ctx: CommandContext): Script {
  const { doc } = ctx;
  if (change && pending) {
    const [{ spec, all }, t] = [change, pending];
    [change, pending] = [null, null];
    yield* apply1(ctx, all ? t : { ...t, ids: t.ids.slice(0, 1) }, spec);
    return;
  }
  let t = chosen;
  chooseHoles(null);
  if (!t) {
    if (!ready(ctx)) return;
    const p = yield* pick(ctx, 'Otwór, kieszeń albo gwint');
    if (!p) return;
    t = { solid: p.seen.owner, ids: p.seen.ids };
  }
  const now = found(doc, t);
  const why = now ? locked(doc, now.e.id) : 'Tych otworów nie ma już w bryle';
  if (!now || why) { ctx.print(why!); return; }
  if (now.list[0]!.kind === 'stud') { yield* editStud(ctx, now.e, now.list[0]!); return; }
  pending = t;
  ctx.ui('hole-edit');
}

function* apply1(ctx: CommandContext, t: HoleTarget, mm: HoleSpec): Script {
  const { doc } = ctx;
  const now = found(doc, t);
  if (!now) { ctx.print('Tych otworów nie ma już w bryle'); return; }
  const { e, list } = now;
  const spec = inUnits(mm, 1 / mmOf(doc));
  const same = list.every((f) => sameBore(f, spec));
  const back = invert3(e.m);
  // Rowki w piaście idą za otworem. Większy otwór pochłonąłby rowek, więc rowek wydłuża się przed powiększeniem; przy mniejszym ustawia się go po zmianie.
  const hubs = same || spec.slot ? [] : list.flatMap((f) => hubsOf(e, f));
  const r = spec.d / 2;
  const [wider, narrower] = [hubs.filter((g) => r > g.slot!.bore!), hubs.filter((g) => r < g.slot!.bore!)];
  /** Gdy któryś krok się nie uda, bryła wraca do stanu sprzed zmiany. */
  const undone = () => { ctx.tx.replace(e); };
  if (!(yield* carryHubs(ctx, e.id, wider, (g) => [g.slot!.bore!, hubDepth(g) + r - g.slot!.bore!]))) { undone(); return; }
  const done = same
    ? yield* relabel(ctx, e, withIds(e.shape.features ?? []).map((f) => { const w = list.find((x) => x.id === f.id); if (!w) return f; const { thread: _, ...bare } = w; return moveFeature({ ...bare, ...(spec.thread && { thread: spec.thread }) }, back); }))
    : yield* rebuild(ctx, doc.entitiesOf(MODEL).get(e.id) as SolidEnt, spec, list.map((f) => ({ id: f.id!, p: hubShift(f, spec), dir: f.dir, ...(f.slot && { u: f.slot.u }), tie: tieOf(f) })));
  if (!done || !(yield* carryHubs(ctx, e.id, narrower, (g) => [r, hubDepth(g)]))) { undone(); return; }
  ctx.print(`Zmieniono: ${times(list.length, say(doc, { ...list[0]!, thread: undefined, head: undefined, ...spec } as Feature))}${keyHint(doc, hubs, spec.d)}`);
}
/** Rowek zachowuje wymiary, więc przy nowej średnicy może nie pasować do normy. */
function keyHint(doc: Drawing, hubs: readonly Feature[], d: number): string {
  const key = hubs.length ? keyFor(d * mmOf(doc)) : null;
  return key && Math.abs(key.b - hubs[0]!.d * mmOf(doc)) > 1e-3 ? `. Rowek w piaście został bez zmian, a do tej średnicy norma podaje wpust ${key.b}×${key.h}` : '';
}

const shifted = (p: Vec3, d: Vec3, t = 1): Vec3 => ({ x: p.x + d.x * t, y: p.y + d.y * t, z: p.z + d.z * t });
const hubAxis = (f: Feature): Vec3 => shifted(f.at, f.slot!.u, -hubReach(f));
/** Rowek w piaście mierzy się od ściany otworu, więc przy innych wymiarach jego środek leży gdzie indziej. */
const hubShift = (f: Feature, spec: HoleSpec): Vec3 => (f.slot?.use === 'hub' && f.slot.bore && spec.slot ? hubAt(hubAxis(f), f.slot.u, f.slot.bore, spec.d, spec.slot.length - hubLap(f.slot.bore, spec.d)).at : f.at);

/** Rowki w piaście, które stoją na ścianie otworu f. */
function hubsOf(e: SolidEnt, f: Feature): Feature[] {
  if (f.kind !== 'hole') return [];
  return withIds(e.shape.features ?? []).map((g) => moveFeature(g, e.m)).filter((g) => {
    if (g.slot?.use !== 'hub' || !g.slot.bore || Math.abs(dot3(g.dir, f.dir)) < 1 - 1e-6 || Math.abs(g.slot.bore - f.d / 2) > f.d * 1e-3) return false;
    const w = shifted(hubAxis(g), f.at, -1);
    const off = shifted(w, f.dir, -dot3(w, f.dir));
    return Math.hypot(off.x, off.y, off.z) < f.d * 1e-3;
  });
}
/** Ustawia rowki od nowa przy otworze przesuniętym o d; fit podaje jego promień i głębokość rowka. */
function* carryHubs(ctx: CommandContext, owner: number, hubs: readonly Feature[], fit: (g: Feature) => readonly [number, number], d: Vec3 = { x: 0, y: 0, z: 0 }): Generator<Ask, boolean, Answer> {
  for (const g of hubs) {
    const [bore, t] = fit(g);
    if (g.d >= bore * 2 || t <= hubLap(bore, g.d) * 0.5) { ctx.print('Rowek jest za szeroki do tak małego otworu. Usuń go albo zwęź przed zmianą średnicy'); return false; }
    const { at, slot } = hubAt(shifted(hubAxis(g), d), g.slot!.u, bore, g.d, t);
    const e = ctx.doc.entitiesOf(MODEL).get(owner) as SolidEnt;
    if (!(yield* rebuild(ctx, e, { d: g.d, depth: null, slot: slotOf(slot) }, [{ id: g.id!, p: at, dir: g.dir, u: slot.u, tie: tieOf(g) }]))) return false;
  }
  return true;
}

function* editStud(ctx: CommandContext, e: SolidEnt, f: Feature): Script {
  const { doc } = ctx;
  const mm = mmOf(doc);
  const options = threadsFor(f.d * mm, false);
  const now = Math.max(0, options.findIndex((o) => o.name === f.thread?.name));
  const next = yield* threadLength(options.length ? options : [], now, true);
  const all = withIds(e.shape.features ?? []);
  if (next === 'drop') {
    const { features: _, ...shape } = e.shape;
    const left = all.filter((x) => x.id !== f.id);
    ctx.tx.replace({ ...e, shape: { ...shape, ...(left.length && { features: left }) } });
    ctx.print(`Usunięto: gwint ${say(doc, f)}`);
    return;
  }
  if (!next) return;
  const made: Feature = { ...f, thread: { name: next.size.name, d: next.size.d / mm, core: coreOf(next.size) / mm, length: next.length } };
  if (yield* relabel(ctx, e, all.map((x) => (x.id === f.id ? moveFeature(made, invert3(e.m)) : x)))) ctx.print(`Zmieniono: gwint ${say(doc, made)}`);
}

// ── Przesunięcie ────────────────────────────────────────────────────────────

function* move(ctx: CommandContext): Script {
  const { doc } = ctx;
  if (!ready(ctx)) return;
  const p = yield* pick(ctx, 'Otwór do przesunięcia');
  if (!p) return;
  const { seen } = p;
  if (seen.f.kind === 'stud') { ctx.print('Gwintu na wałku nie da się przesunąć osobno. Zmień jego długość komendą EDYTUJOTWOR'); return; }
  const view = doc.layout ? viewUnder(doc, [p.at]) : null;
  // Na przekroju łamanym odległości między pasami nie są prawdziwe, więc nie ma jak zmierzyć przesunięcia.
  if (view?.section?.path) { ctx.print('Na przekroju łamanym nie da się przesuwać otworów. Wskaż otwór na zwykłym rzucie'); return; }
  const [m, frame] = view ? [doc.views.map(view), frameOf(view)] : [FLAT, LOOKS.top];
  const { k } = m;
  const from = m.toPaper(project(frame, seen.f.at));
  /** Przesunięcie w przestrzeni: tylko w poprzek osi, bo wzdłuż niej otwór zaczyna się zawsze na powierzchni. */
  const shift = (q: Vec) => {
    const [a, b] = [unproject(frame, m.toPlane(q)), unproject(frame, project(frame, seen.f.at))];
    const d = { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
    const along = dot3(d, seen.f.dir);
    return { x: d.x - seen.f.dir.x * along, y: d.y - seen.f.dir.y * along, z: d.z - seen.f.dir.z * along };
  };
  const e0 = doc.entitiesOf(MODEL).get(seen.owner) as SolidEnt;
  const set = setOf(withIds(e0.shape.features ?? []), seen.f.id!);
  // Otwór z szyku ciągnie za sobą cały szyk; osobno przesuwa się na życzenie.
  let scope: 'set' | 'one' | 'all' = set ? 'set' : 'one';
  const name = say(doc, seen.f);
  for (;;) {
    const ids = scope === 'all' ? seen.ids : scope === 'one' ? seen.ids.slice(0, 1) : [seen.f.id!, ...set!.members.map((f) => f.id!).filter((x) => x !== seen.f.id)];
    const ghost = (q: Vec): Draft[] => {
      const d = shift(q);
      return (found(doc, { solid: seen.owner, ids })?.list ?? []).flatMap((f): Draft[] => {
        if (Math.abs(dot3(f.dir, frame.back)) < 1 - 1e-6) return [];
        const c = { x: f.at.x + d.x, y: f.at.y + d.y, z: f.at.z + d.z };
        return f.slot ? pocketLoops({ ...f, at: c }, frame).map((l) => ({ type: 'polyline', closed: true, pts: l.map((x) => m.toPaper(x)) })) : [{ type: 'circle', c: m.toPaper(project(frame, c)), r: (f.d / 2) * k }];
      });
    };
    const a = yield* askPoint(`Nowe miejsce: ${times(ids.length, name)}${scope === 'set' ? ', cały szyk' : ''}`, {
      base: from, preview: ghost,
      keywords: [{ key: 'O', label: 'Odległość od punktu' }, ...(seen.f.slot && !set && scope === 'one' ? [{ key: 'K', label: 'Obróć' }] : []), ...(set ? [{ key: 'T', label: scope === 'one' ? 'Cały szyk' : 'Tylko ten' }] : []),
        ...(seen.ids.length > (set?.members.length ?? 1) ? [{ key: 'W', label: scope === 'all' ? (set ? 'Cały szyk' : 'Tylko ten') : 'Wszystkie jednakowe' }] : [])],
    });
    if (a === null) return;
    if (a === 'K') {
      const now = project(frame, seen.f.slot!.u);
      const hub = seen.f.slot!.use === 'hub' && !!seen.f.slot!.bore;
      const turn = yield* askNumber('Kąt długości w stopniach', { def: Math.round((((angleOf(now) + TAU) % (hub || seen.f.slot!.loops ? TAU : Math.PI)) / DEG) * 1e4) * 1e-4 * DEG, angle: true });
      if (typeof turn !== 'number') continue;
      const own = found(doc, { solid: seen.owner, ids: [seen.f.id!] })!;
      const u = unproject(frame, polar(v(0, 0), turn, 1));
      // Rowek w piaście obraca się wokół osi otworu, a każdy inny wokół własnego środka.
      const p = hub ? hubAt(hubAxis(seen.f), u, seen.f.slot!.bore!, seen.f.d, hubDepth(seen.f)).at : seen.f.at;
      if (yield* rebuild(ctx, own.e, specOfFeature(seen.f), [{ id: seen.f.id!, p, dir: seen.f.dir, u, tie: {} }])) ctx.print(`Obrócono: ${name}`);
      return;
    }
    if (a === 'W') { scope = scope !== 'all' ? 'all' : set ? 'set' : 'one'; continue; }
    if (a === 'T') { scope = scope === 'one' ? 'set' : 'one'; continue; }
    const to = typeof a === 'string' ? yield* offsetFrom(ctx, () => m) : a;
    if (!to) continue;
    const d = shift(to);
    const far = Math.hypot(d.x, d.y, d.z);
    if (far < 1e-9) { ctx.print('Otwór zostaje na swoim miejscu'); return; }
    const tied = retie(withIds(e0.shape.features ?? []).map((f) => moveFeature(f, e0.m)), ids, d);
    // W szyku mogą być otwory różnej wielkości, a silnik wierci naraz jednakowe.
    const groups = new Map<string, number[]>();
    for (const f of found(doc, { solid: seen.owner, ids })!.list) { const t = JSON.stringify(specOfFeature(f)); groups.set(t, [...(groups.get(t) ?? []), f.id!]); }
    const hubs = found(doc, { solid: seen.owner, ids })!.list.flatMap((f) => hubsOf(e0, f)).filter((g) => !ids.includes(g.id!));
    let keep: Feature[] | undefined = tied.map((f) => moveFeature(f, invert3(e0.m)));
    for (const [spec, own] of [...merged(groups)]) {
      const now = found(doc, { solid: seen.owner, ids: own })!;
      const spots = now.list.map((f) => ({ id: f.id!, p: { x: f.at.x + d.x, y: f.at.y + d.y, z: f.at.z + d.z }, dir: f.dir, ...(f.slot && { u: f.slot.u }), tie: tieOf(tied.find((x) => x.id === f.id)!) }));
      if (!(yield* rebuild(ctx, now.e, spec, spots, [], keep ?? now.e.shape.features))) { ctx.tx.replace(e0); return; }
      keep = undefined;
    }
    if (!(yield* carryHubs(ctx, seen.owner, hubs, (g) => [g.slot!.bore!, hubDepth(g)], d))) { ctx.tx.replace(e0); return; }
    ctx.print(`Przesunięto: ${times(ids.length, name)} o ${formatNumber(far, 3).replace('.', ',')} ${doc.modelSettings.units}`);
    return;
  }
}

/** Otwory o wymiarach różniących się tylko zaokrągleniem to jedna grupa. */
function merged(groups: ReadonlyMap<string, readonly number[]>): [HoleSpec, number[]][] {
  const out: [HoleSpec, number[]][] = [];
  for (const [t, ids] of groups) {
    const spec = JSON.parse(t) as HoleSpec;
    const same = out.find(([s]) => sameBore({ ...spec } as Feature, s) && s.thread?.name === spec.thread?.name && (s.thread?.length ?? null) === (spec.thread?.length ?? null));
    if (same) same[1].push(...ids); else out.push([spec, [...ids]]);
  }
  return out;
}

// ── Usuwanie ────────────────────────────────────────────────────────────────

function* erase(ctx: CommandContext): Script {
  const { doc } = ctx;
  const list: { solid: EntityId; id: number; same: readonly number[]; mark: readonly Draft[] }[] = [];
  const preset = chosen;
  chooseHoles(null);
  if (preset) {
    const why = locked(doc, preset.solid);
    if (why) { ctx.print(why); return; }
    for (const id of preset.ids) list.push({ solid: preset.solid, id, same: [], mark: [] });
  } else {
    if (!ready(ctx)) return;
    for (;;) {
      const p = yield* askPoint(`Otwór do usunięcia${list.length ? `, wybrano ${list.length}` : ''}`, {
        preview: (q) => { const s = hit(ctx, q); return [...list.flatMap((x) => x.mark), ...(typeof s === 'string' ? [] : s.mark)]; },
        ...(list.some((x) => x.same.length > 1) && { keywords: [{ key: 'W', label: 'Wszystkie jednakowe' }] }),
      });
      if (p === null) break;
      if (typeof p === 'string') {
        for (const x of [...list]) for (const id of x.same) if (!list.some((y) => y.solid === x.solid && y.id === id)) list.push({ solid: x.solid, id, same: [], mark: [] });
        continue;
      }
      const s = hit(ctx, p);
      if (typeof s === 'string') { ctx.print(s); continue; }
      const i = list.findIndex((x) => x.solid === s.owner && x.id === s.ids[0]);
      if (i < 0) list.push({ solid: s.owner, id: s.ids[0]!, same: s.ids, mark: s.mark }); else list.splice(i, 1);
    }
  }
  const names = new Map<string, number>();
  for (const solid of new Set(list.map((x) => x.solid))) {
    const now = found(doc, { solid, ids: list.filter((x) => x.solid === solid).map((x) => x.id) });
    if (!now) continue;
    for (const f of now.list) { const t = `${f.kind === 'stud' ? 'gwint ' : ''}${say(doc, f)}`; names.set(t, (names.get(t) ?? 0) + 1); }
    // Gwint na wałku to tylko opis walca, więc znika bez zmiany kształtu.
    const drop = now.list.filter((f) => f.kind !== 'stud').map((f) => f.id!);
    const keep = untie(withIds(now.e.shape.features ?? []).filter((f) => !now.list.some((x) => x.kind === 'stud' && x.id === f.id)), drop);
    if (drop.length) { if (!(yield* rebuild(ctx, now.e, undefined, [], drop, keep))) return; } else {
      const { features: _, ...shape } = now.e.shape;
      ctx.tx.replace({ ...now.e, shape: { ...shape, ...(keep.length && { features: keep }) } });
    }
  }
  if (names.size) ctx.print(`Usunięto: ${[...names].map(([t, n]) => times(n, t)).join(', ')}`);
}

// ── Rozpoznawanie ───────────────────────────────────────────────────────────

/** Lista otworów do komunikatu, jednakowe razem. */
export function holeList(doc: Drawing, list: readonly Feature[]): string {
  const names = new Map<string, number>();
  for (const f of list) { const t = say(doc, f); names.set(t, (names.get(t) ?? 0) + 1); }
  const all = [...names].map(([t, n]) => times(n, t));
  return all.length > 6 ? `${all.slice(0, 5).join(', ')} i ${all.length - 5} innych rodzajów` : all.join(', ');
}

function* recognize(ctx: CommandContext): Script {
  const { doc, selection } = ctx;
  const usable = (e: { type: string }): e is SolidEnt => e.type === 'solid' && !!(e as SolidEnt).shape.brep && doc.isEditable(e as SolidEnt);
  const all = [...doc.entitiesOf(MODEL).values()].filter(usable);
  const picked = all.filter((e) => selection.ids.has(e.id));
  const list = picked.length ? picked : all;
  if (!list.length) { ctx.print('Model nie ma brył z dokładnym kształtem, w których można szukać otworów'); return; }
  // Ta sama część w wielu miejscach ma jeden kształt, więc sprawdzamy go raz.
  const done = new Map<SolidEnt['shape'], readonly Feature[]>();
  const added: Feature[] = [];
  for (const e of list) {
    let features = done.get(e.shape);
    if (!features) {
      const { pos, idx } = e.shape;
      const r = yield { kind: 'wait', prompt: 'Szukam otworów', task: ctx.solve({ op: 'recognize', a: { ...placed(e), mesh: { pos, idx } } }) };
      if (r.t !== 'done') { ctx.print(r.t === 'failed' ? r.message : 'Przerwano'); return; }
      done.set(e.shape, features = r.result.features ?? []);
    }
    const known = new Set(withIds(e.shape.features ?? []).map((f) => f.id));
    added.push(...features.filter((f) => !known.has(f.id)).map((f) => moveFeature(f, e.m)));
  }
  if (!added.length) { ctx.print('W tych bryłach nie ma otworów, których program jeszcze nie zna'); return; }
  const shapes = new Map([...done].map(([s, features]) => [s, { ...s, ...(features.length && { features }) }]));
  for (const e of list) if (done.get(e.shape)!.length > (e.shape.features?.length ?? 0)) ctx.tx.replace({ ...e, shape: shapes.get(e.shape)! });
  ctx.print(`Rozpoznano otwory: ${holeList(doc, added)}`);
}

export const HOLE_EDITS: readonly CommandDef[] = [
  { name: 'HOLEFIND', label: 'Rozpoznaj otwory', aliases: ['ROZPOZNAJOTWORY'], run: recognize },
  { name: 'HOLEEDIT', label: 'Zmień otwór', aliases: ['EDYTUJOTWOR', 'EDYTUJOTWÓR'], run: edit },
  { name: 'HOLEMOVE', label: 'Przesuń otwór', aliases: ['PRZESUNOTWOR', 'PRZESUŃOTWÓR'], run: move },
  { name: 'HOLEERASE', label: 'Usuń otwór', aliases: ['USUNOTWOR', 'USUŃOTWÓR'], run: erase },
];

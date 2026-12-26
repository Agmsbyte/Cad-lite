import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { chooseHoles } from '../src/commands/holeEdit';
import { type Anchor, type CutLine, followLine } from '../src/document/cutFollow';
import { dimValue } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { addLayout } from '../src/document/layout';
import type { DimEnt, LeaderEnt, Shape, SolidEnt } from '../src/document/types';
import { viewsOf } from '../src/document/viewSet';
import { type Curve, pathCurves, signedArea } from '../src/geometry/curves';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { type Vec, v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { gripsOf } from '../src/interaction/grips';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult, Placed } from '../src/kernel/protocol';

/** Otwór o promieniu 5, który przeszedł z (x, y) do (x1, y1). */
const hole = (x: number, y: number, x1 = x, y1 = y, reach = 5): Anchor => ({ was: v(x, y), now: v(x1, y1), reach });
const flat = (l: CutLine | null) => l && ('q' in l ? { y: Math.round(l.q.y * 1e6) / 1e6, d: [l.d.x, l.d.y].map((n) => Math.round(n * 1e6) / 1e6) } : l.pts.map((p) => [p.x, p.y].map((n) => Math.round(n * 1e6) / 1e6)));
const line = (y: number): CutLine => ({ q: v(3, y), d: v(1, 0) });
const path = (main: number, ...pts: [number, number][]): CutLine => ({ pts: pts.map(([x, y]) => v(x, y)), main });
const none = () => null;
const go = (l: CutLine, a: Anchor[], find: (p: Vec) => Vec | null = none, whole: Vec | null = null, others: { p: Vec; reach: number }[] = []) => followLine(l, a, find, whole, 1e-4, others);
const STEPS = path(0, [30, 20], [45, 20], [45, 40], [75, 40], [75, 60], [90, 60]);

describe('linia prosta', () => {
  it('idzie w poprzek za swoim otworem, a ruch wzdłuż niej niczego nie zmienia', () => {
    expect(flat(go(line(20), [hole(30, 20, 34, 27)]))).toEqual({ y: 27, d: [1, 0] });
    const l = line(20); expect(go(l, [hole(30, 20, 60, 20)])).toBe(l); expect(go(l, [])).toBe(l);
  });
  it('kilka otworów przesuniętych razem', () => { expect(flat(go(line(20), [hole(30, 20, 30, 25), hole(60, 20, 70, 25)]))).toEqual({ y: 25, d: [1, 0] }); });
  it('otwory, które się rozjechały, dostają uskok w połowie drogi między swoimi brzegami', () => {
    expect(flat(go(line(20), [hole(30, 20), hole(60, 20, 60, 30)]))).toEqual([[30, 20], [45, 20], [45, 30], [60, 30]]);
    // Duży otwór odsuwa uskok od siebie.
    expect(flat(go(line(20), [hole(30, 20, 30, 20, 15), hole(60, 20, 60, 30)]))).toEqual([[30, 20], [50, 20], [50, 30], [60, 30]]);
  });
  it('nowy uskok omija otwory, które do linii nie należą', () => {
    const step = (x: number, y: number, reach: number) => (flat(go(line(20), [hole(30, 20), hole(60, 20, 60, 30)], none, null, [{ p: v(x, y), reach }])) as number[][])[1]![0];
    expect(step(47, 27, 4)).toBe(39); expect(step(41, 23, 4)).toBe(50); expect(step(45, 60, 8)).toBe(45);
    // Nie ma gdzie uciec, więc zostaje w połowie drogi.
    expect(step(45, 27, 12)).toBe(45);
  });
  it('otwory naprzeciw siebie', () => { expect(go(line(20), [hole(30, 20), hole(60, 20, 30, 50)])).toBeNull(); });
  it('całe ciało przesunięte razem z linią', () => { expect(flat(go(line(20), [], none, v(7, 9)))).toEqual({ y: 29, d: [1, 0] }); });
});

describe('linia z uskokami', () => {
  it('odcinek idzie za otworem, a uskoki zostają', () => { expect(flat(go(STEPS, [hole(30, 20), hole(60, 40, 62, 48), hole(90, 60)]))).toEqual([[30, 20], [45, 20], [45, 48], [75, 48], [75, 60], [90, 60]]); });
  it('uskok ustępuje otworowi, który na niego wjechał', () => {
    expect(flat(go(STEPS, [hole(30, 20), hole(60, 40, 73, 40), hole(90, 60)]))).toEqual([[30, 20], [45, 20], [45, 40], [81.5, 40], [81.5, 60], [90, 60]]);
    // Otwory zamieniły się kolejnością, więc linia przechodzi przez nie w nowej kolejności.
    expect(flat(go(STEPS, [hole(30, 20), hole(60, 40, 110, 40), hole(90, 60)]))).toEqual([[30, 20], [60, 20], [60, 60], [100, 60], [100, 40], [110, 40]]);
  });
  it('dwa otwory na jednym poziomie tracą uskok między sobą, a wszystkie na jednym dają zwykły przekrój', () => {
    expect(flat(go(STEPS, [hole(30, 20), hole(60, 40, 60, 20), hole(90, 60)]))).toEqual([[30, 20], [75, 20], [75, 60], [90, 60]]);
    expect(flat(go(STEPS, [hole(30, 20), hole(60, 40, 60, 20), hole(90, 60, 90, 20)]))).toEqual({ y: 20, d: [1, 0] });
  });
  it('odcinek bez otworu zostaje na swoim miejscu', () => {
    expect(flat(go(STEPS, [hole(30, 20, 30, 25), hole(90, 60)]))).toEqual([[30, 25], [45, 25], [45, 40], [75, 40], [75, 60], [90, 60]]);
    // Jedyny przesunięty otwór nie zabiera ze sobą reszty linii.
    expect(flat(go(STEPS, [hole(30, 20, 32, 25)]))).toEqual([[32, 25], [45, 25], [45, 40], [75, 40], [75, 60], [90, 60]]);
  });
  it('wszystkie otwory o tyle samo: przesuwa się cała linia razem z uskokami', () => {
    const d = (x: number, y: number) => hole(x, y, x + 10, y - 3); const out = [[40, 17], [55, 17], [55, 37], [85, 37], [85, 57], [100, 57]];
    expect(flat(go(STEPS, [d(30, 20), d(60, 40), d(90, 60)]))).toEqual(out); expect(flat(go(STEPS, [d(30, 20)], none, v(10, -3)))).toEqual(out);
  });
  it('pionowa i narysowana od drugiego końca', () => {
    const up = path(4, [60, 90], [60, 75], [40, 75], [40, 45], [20, 45], [20, 30]); const swap = (x: number, y: number, y1: number, x1: number): Anchor => ({ was: v(y, x), now: v(y1, x1), reach: 5 });
    const l = go(up, [swap(30, 20, 20, 30), swap(60, 40, 48, 62), swap(90, 60, 60, 90)]); expect(flat(l)).toEqual([[60, 90], [60, 75], [48, 75], [48, 45], [20, 45], [20, 30]]); expect(l && 'pts' in l && l.main).toBe(4);
  });
  it('otwór za końcem linii też się liczy', () => { expect(flat(go(STEPS, [hole(30, 20), hole(60, 40), hole(90, 60), hole(120, 60, 120, 80)]))).toEqual([[30, 20], [45, 20], [45, 40], [75, 40], [75, 60], [105, 60], [105, 80], [120, 80]]); });
});

describe('linia pod kątem', () => {
  const BENT = path(0, [-60, 0], [0, 0], [19, 33]);
  it('koniec idzie za otworem na okręgu, a oś zostaje', () => { expect(flat(go(BENT, [hole(0, 0), hole(19, 33, 33, 19)]))).toEqual([[-60, 0], [0, 0], [33, 19]]); expect(flat(go(BENT, [hole(19, 33, 33, 19)]))).toEqual([[-60, 0], [0, 0], [33, 19]]); });
  it('wolny koniec trzyma kierunek swojego odcinka', () => { expect(flat(go(BENT, [hole(0, 0, 0, 5), hole(19, 33)]))).toEqual([[-60, 5], [0, 5], [19, 33]]); });
  it('załamanie w miejscu, które nie jest otworem, ale ma odpowiednik po zmianie', () => { expect(flat(go(BENT, [hole(19, 33)], (p) => (p.x === 0 && p.y === 0 ? v(2, 0) : null)))).toEqual([[-58, 0], [2, 0], [19, 33]]); });
  it('otwór w środku końcowego odcinka obraca go, a w środku innego dodaje załamanie', () => {
    const l = path(0, [-60, 0], [0, 0], [0, 80]); expect(flat(go(l, [hole(0, 0), hole(0, 40, 24, 32)]))).toEqual([[-60, 0], [0, 0], [48, 64]]);
    const m = path(0, [-60, 0], [0, 0], [40, 40]); expect(flat(go(m, [hole(-60, 0), hole(-30, 0, -30, 9), hole(0, 0), hole(40, 40)]))).toEqual([[-60, 0], [-30, 9], [0, 0], [40, 40]]);
  });
  it('załamanie, które się wyprostowało', () => { const l = go(BENT, [hole(0, 0), hole(19, 33, 38, 0)]); expect(flat(l)).toEqual({ y: 0, d: [1, 0] }); });
  it('zawrócona linia', () => { expect(go(BENT, [hole(0, 0), hole(19, 33, -38, 0)])).toBeNull(); });
  it('bez ruchu zostaje ta sama', () => { expect(go(BENT, [hole(0, 0), hole(19, 33)])).toBe(BENT); });
});

// ── Arkusz ──────────────────────────────────────────────────────────────────

let oc: OpenCascadeInstance; let plate: Shape; let raw: Shape; let flange: Shape; let shaft: Shape;
const one = (job: unknown): Shape => runJob(oc, job as Job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, mesh: { pos: s.pos, idx: s.idx }, ...(s.features && { features: s.features }) });
const drill = (s: Shape, d: number, x: number, y: number, spec: Partial<HoleSpec> = {}) => one({ op: 'hole', a: at(s), spec: { d, depth: null, ...spec }, spots: [{ p: { x, y, z: 99 }, dir: { x: 0, y: 0, z: -1 }, ...(spec.slot && { u: { x: 1, y: 0, z: 0 } }) }] });
const LYING: Mat3D = [0, 0, -1, 0, 1, 0, 1, 0, 0, 0, 0, 0];
beforeAll(async () => {
  oc = await loadForNode();
  plate = drill(drill(drill(one({ op: 'box', w: 120, d: 80, h: 20 }), 10, 30, 20), 20, 60, 40), 16, 90, 60);
  // Dwa otwory wycięte walcem, bez numerów.
  raw = one({ op: 'subtract', a: [at(one({ op: 'box', w: 120, d: 80, h: 20 }))], b: [at(one({ op: 'cylinder', r: 8, h: 40 }), shift3(40, 30, -10)), at(one({ op: 'cylinder', r: 5, h: 40 }), shift3(90, 30, -10))] });
  flange = drill(one({ op: 'subtract', a: [at(one({ op: 'cylinder', r: 50, h: 10 }))], b: [at(one({ op: 'cylinder', r: 15, h: 40 }), shift3(0, 0, -10))] }), 8, 38 * Math.cos(Math.PI / 3), 38 * Math.sin(Math.PI / 3));
  const bar = one({ op: 'union', a: [at(one({ op: 'cylinder', r: 15, h: 120 }), LYING)], b: [at(one({ op: 'cylinder', r: 25, h: 20 }), [0, 0, -1, 0, 1, 0, 1, 0, 0, 120, 0, 0])] });
  shaft = drill(bar, 8, 50, 0, { depth: 4, slot: { length: 40, r: 4, use: 'key' } });
}, 30000);

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const settle = async () => { for (let i = 0; i < 100 && cad.active; i++) await new Promise((r) => setTimeout(r, 4)); await updater.ready(); };
const views = () => viewsOf(doc, doc.active);
const top = () => views().find((e) => !e.section && !e.detail)!;
const section = (k = 0) => views().filter((e) => e.section && !e.detail)[k]!;
const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
const state = () => JSON.stringify(snapshot(doc));
const upright = (l: readonly Curve[]) => l.flatMap((c) => (c.t === 'seg' && Math.abs(c.a.x - c.b.x) < 1e-6 ? [Math.round(c.a.x * 1e3) / 1e3] : [])).sort((a, b) => a - b);
/** Pionowe kreski przekroju w układzie płyty, której lewy brzeg stoi na x = 90. */
const walls = () => upright(doc.views.lines(section()).visible).map((x) => Math.round((x - 90) * 100) / 100);
const area = () => doc.views.current(section())!.cuts!.reduce((s, c) => s + c.loops.reduce((q, l, i) => q + (i ? -1 : 1) * Math.abs(signedArea(pathCurves({ ...l, closed: true }))), 0), 0);
const route = (e = section()) => e.section!.path?.map((q) => [q.x, q.y].map((n) => Math.round(n * 1e4) / 1e4));
const start = async (s: Shape, view = 'G', m = I3) => {
  doc.activate(0); doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: s, m }); });
  const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id); type('RZUTY', 'S', '1', view, '150,150', ''); await updater.ready();
};
const paper = (x: number, y: number) => { const q = doc.views.map(top()).toPaper({ x, y }); return `${q.x},${q.y}`; };
const stepped = async () => { type('PRZEKROJLAMANY', paper(30, 20), paper(60, 40), paper(90, 60), '', '150,260'); await settle(); };
const straight = async (y: number) => { type('PRZEKROJ'); cad.answer({ t: 'pick', e: top(), p: v(150, 150) }); type(paper(30, y), 'H', '150,260'); await settle(); };
const move = async (x: number, y: number, x1: number, y1: number) => { type('PRZESUNOTWOR', paper(x, y), paper(x1, y1)); await settle(); };
/** Otwór przesunięty, cofnięty, ponowiony i znów cofnięty: rysunek wraca do tego samego co do bajta. */
const andBack = (was: string) => { const now = state(); expect(now).not.toBe(was); doc.undo(); expect(state()).toBe(was); doc.redo(); expect(state()).toBe(now); doc.undo(); expect(state()).toBe(was); };

beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View(); view.width = 1200; view.height = 800; view.center = v(200, 150); view.scale = 3;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  chooseHoles(null);
});

describe('na arkuszu', () => {
  it('przekrój z uskokami: odcinek, wymiar i opis idą za otworem, a cofnięcie wraca do bajta', async () => {
    await start(plate); await stepped(); const y = section().p.y; const E = () => [...doc.entities.values()]; const { body } = doc.views.lines(section());
    type('OPISOTWORU', `150,${y}`, '40,250', ''); type('DLI', `140,${body.maxY}`, `160,${body.maxY}`, `150,${body.maxY + 10}`); const dim = () => E().find((x): x is DimEnt => x.type === 'dim')!; const note = () => E().find((x): x is LeaderEnt => x.type === 'leader')!;
    expect(dimValue(dim())).toBeCloseTo(20, 6); const [was, tip] = [state(), note().tips[0]!.x];
    await move(60, 40, 64, 48); expect(route()).toEqual([[30, 20], [45, 20], [45, 48], [75, 48], [75, 60], [90, 60]]); expect(walls()).toEqual([0, 25, 35, 54, 74, 82, 98, 120]); expect(area()).toBeCloseTo((120 - 46) * 20, 4);
    expect([dim().a.x, dim().b.x].sort()).toEqual([144, 164].map((n) => expect.closeTo(n, 6))); expect(note().tips[0]!.x - tip).toBeCloseTo(4, 6); expect(gripsOf(section(), 1, undefined, doc)).toHaveLength(6);
    andBack(was);
  });

  it('prosty przekrój: jeden otwór przesuwa linię, dwa rozsunięte dostają uskok, a po powrocie znika', async () => {
    await start(drill(plate, 12, 90, 20)); await straight(20); expect(walls()).toEqual([0, 25, 35, 84, 96, 120]); const was = state();
    await move(30, 20, 34, 27); expect(route()).toEqual([[34, 27], [61.5, 27], [61.5, 20], [90, 20]]); expect(walls()).toEqual([0, 29, 39, 84, 96, 120]); expect(log.at(-1)).toBe('Linia przekroju A–A dostała uskok, bo jej otwory nie leżą już na jednej prostej'); andBack(was);
    await move(30, 20, 34, 27); await move(90, 20, 90, 27); expect(section().section!.path).toBeUndefined(); expect(section().section!.through.y).toBeCloseTo(27, 9); expect(walls()).toEqual([0, 29, 39, 84, 96, 120]); expect(section().section).toMatchObject({ right: { x: 1 }, name: 'A' });
    doc.undo(); doc.undo(); expect(state()).toBe(was);
  });
  it('jeden otwór na prostej linii', async () => { await start(plate); await straight(20); const was = state(); await move(30, 20, 40, 12); expect(section().section!.through.y).toBeCloseTo(12, 9); expect(route()).toBeUndefined(); expect(walls()).toEqual([0, 35, 45, 120]); expect(log.join()).not.toContain('uskok'); andBack(was); });

  it('otwór, który stanął na linii, a potem wrócił przez cofnięcie, nie zabiera jej ze sobą', async () => {
    await start(plate); await straight(20); const was = state(); await move(60, 40, 60, 20); expect(route()).toBeUndefined(); expect(section().section!.through.y).toBeCloseTo(20, 9); andBack(was);
    // Zwykłe przesunięcie w to samo miejsce to nowa zmiana, więc teraz linia idzie za oboma otworami.
    await move(60, 40, 60, 20); await move(60, 20, 60, 40); expect(route()).toEqual([[30, 20], [42.5, 20], [42.5, 40], [60, 40]]);
  });

  it('linia na stałe, otwory naprzeciw siebie i linia poza otworami', async () => {
    await start(plate); await stepped(); doc.transact('f', (tx) => tx.replace({ ...section(), section: { ...section().section!, fixed: true } })); const line = JSON.stringify(section()); await move(60, 40, 64, 48); expect(JSON.stringify(section())).toBe(line); doc.undo(); doc.undo();
    await move(60, 40, 30, 60); expect(route()![0]).toEqual([30, 20]); expect(route()).toHaveLength(6); expect(log.at(-1)).toBe('Linia przekroju A–A została na miejscu, bo nie da się jej poprowadzić przez wszystkie otwory'); doc.undo();
    doc.undo(); await straight(33); const free = JSON.stringify(section()); await move(60, 40, 64, 48); expect(JSON.stringify(section())).toBe(free);
  });

  it('uskok na arkuszu omija sąsiedni otwór', async () => {
    await start(drill(plate, 12, 90, 20)); await straight(20); await move(90, 20, 90, 32); expect(route()).toEqual([[30, 20], [42.5, 20], [42.5, 32], [90, 32]]);
    // Linia na poziomie 32 przecina Ø20 w całości, z obiema ścianami.
    const half = Math.sqrt(100 - 64); expect(walls()).toEqual([0, 25, 35, 60 - half, 60 + half, 84, 96, 120]);
  });

  it('otwór wiercony z boku, którego oś leży na linii', async () => {
    const side = (s: Shape, x: number, z: number, id?: number) => one({ op: 'hole', a: at(s), spec: { d: 6, depth: 30 }, spots: [{ ...(id !== undefined && { id }), p: { x, y: -9, z }, dir: { x: 0, y: 1, z: 0 } }] });
    await start(side(one({ op: 'box', w: 120, d: 80, h: 20 }), 40, 10)); type('PRZEKROJ'); cad.answer({ t: 'pick', e: top(), p: v(150, 150) }); type(paper(40, 15), 'V', '260,150'); await settle(); expect(area()).toBeCloseTo(80 * 20 - 6 * 30 - 3 * 6 / 2 / Math.tan(Math.PI * 59 / 180) * 2, -2); const was = state();
    const next = side(solid().shape, 55, 10, solid().shape.features![0]!.id); doc.transact('m', (tx) => tx.replace({ ...solid(), shape: next })); await updater.ready(); expect(section().section!.through.x).toBeCloseTo(55, 9); expect(route()).toBeUndefined(); expect(area()).toBeLessThan(1430); andBack(was);
  });

  it('usunięty otwór i sama zmiana średnicy nie ruszają linii', async () => {
    await start(plate); await stepped(); const line = JSON.stringify(section()); type('USUNOTWOR', paper(60, 40), ''); await settle(); expect(solid().shape.features).toHaveLength(2); expect(JSON.stringify(section())).toBe(line); expect(walls()).toEqual([0, 25, 35, 82, 98, 120]);
  });

  it('cała bryła przesunięta w modelu, także z otworami bez numerów', async () => {
    await start(raw); await straight(30); expect(walls()).toEqual([0, 32, 48, 85, 95, 120]); const was = state(); doc.activate(0); doc.transact('m', (tx) => tx.replace({ ...solid(), m: shift3(0, 15, 0) })); doc.activate(doc.layoutList[0]!.id); await updater.ready();
    expect(section().section!.through.y).toBeCloseTo(45, 9); expect(walls()).toEqual([0, 32, 48, 85, 95, 120]); doc.undo(); expect(state().replace(/"activeLayout":\d+/, '')).toBe(was.replace(/"activeLayout":\d+/, ''));
  });
  it('kilka zmian w modelu, zanim ktoś zajrzy na arkusz', async () => {
    await start(plate); await stepped(); const sheet = doc.active; const was = state(); doc.activate(0); type('PRZESUNOTWOR', '60,40', '64,48'); await settleModel(); type('PRZESUNOTWOR', '64,48', '58,52'); await settleModel(); doc.activate(sheet); await updater.ready();
    expect(route()).toEqual([[30, 20], [45, 20], [45, 52], [75, 52], [75, 60], [90, 60]]); doc.undo(); doc.undo(); doc.activate(sheet); await updater.ready(); expect(state()).toBe(was);
  });

  it('pod kątem: część idzie za otworem na okręgu i obraca się z powrotem do płaszczyzny rysunku', async () => {
    await start(flange); type('PRZEKROJLAMANY', 'K', paper(-60, 0), paper(0, 0), paper(19, 38 * Math.sin(Math.PI / 3)), '', '150,260'); await settle(); expect(area()).toBeCloseTo(620, 4); const was = state();
    const [x, y] = [38 * Math.cos(0.5), 38 * Math.sin(0.5)]; await move(19, 38 * Math.sin(Math.PI / 3), x, y); expect(route()).toEqual([[-60, 0], [0, 0], [x, y].map((n) => Math.round(n * 1e4) / 1e4)]); expect(area()).toBeCloseTo(620, 4); expect(upright(doc.views.lines(section()).visible).map((n) => n - 150)).toEqual([-50, -15, 15, 34, 42, 50].map((n) => expect.closeTo(n, 2)));
    andBack(was);
  });
  it('pod kątem: obrócony główny odcinek obraca płaszczyznę, a wymiar zostaje na otworze', async () => {
    await start(flange); const [hx, hy] = [19, 38 * Math.sin(Math.PI / 3)]; type('PRZEKROJLAMANY', 'K', paper(hx, hy), paper(0, 0), paper(-20, -20), '', '150,260'); await settle(); const was0 = section().section!.right; const { body } = doc.views.lines(section());
    const ends = [...new Set(upright(doc.views.lines(section()).visible))]; const pair = ends.filter((n) => [34, 42].some((m) => Math.abs(Math.abs(n - 150) - m) < 1e-2)); expect(pair).toHaveLength(2); type('DLI', `${pair[0]},${body.maxY}`, `${pair[1]},${body.maxY}`, `${pair[0]! + 4},${body.maxY + 10}`); const dim = () => [...doc.entities.values()].find((x): x is DimEnt => x.type === 'dim')!; expect(dimValue(dim())).toBeCloseTo(8, 4); const was = state();
    await move(hx, hy, 38, 0); expect(area()).toBeCloseTo(620, 4); expect(section().section!.right).not.toEqual(was0); expect(dimValue(dim())).toBeCloseTo(8, 4); expect(log.join()).not.toContain('na miejscu'); andBack(was);
  });

  it('szczegół wycięty z przekroju idzie razem z nim', async () => {
    await start(plate); await stepped(); const { body } = doc.views.lines(section()); type('SZCZEGOL', `140,${body.maxY}`, '8', '330,220'); await settle(); const detail = () => views().find((e) => e.detail)!; const was = state(); const o = detail().o;
    await move(60, 40, 64, 48); expect(detail().section).toEqual(section().section); expect(detail().o.x - o.x).toBeCloseTo(4, 6); expect(doc.views.missing([doc.active])).toEqual([]); andBack(was);
  });

  it('kład idzie za rowkiem, a stojący na widoku razem ze swoim miejscem', async () => {
    await start(shaft, 'P'); const q = paper(42, 0).split(',').map(Number); const kinds: ('on' | 'beside')[] = ['on', 'beside'];
    for (const kind of kinds) {
      type('KLAD'); for (const r of [`${q[0]},${q[1]! + 3}`, ...(kind === 'on' ? [`${q[0]},${q[1]}`] : [`${q[0]},${q[1]! - 60}`])]) { for (let i = 0; i < 100 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 4)); cad.submit(r); } await settle();
      const e = section(); expect(e.section!.profile).toBe(kind); const was = state(); const { features } = solid().shape;
      const next = runJob(oc, { op: 'hole', a: at(solid().shape), spec: { d: 8, depth: 4, slot: { length: 40, r: 4, use: 'key' } }, spots: [{ id: features![0]!.id!, p: { x: 80, y: 0, z: 99 }, dir: { x: 0, y: 0, z: -1 }, u: { x: 1, y: 0, z: 0 } }] }).shapes![0]!; doc.transact('m', (tx) => tx.replace({ ...solid(), shape: next })); await updater.ready();
      expect(section().o.x - e.o.x).toBeCloseTo(30, 6); expect(section().section!.through.x - e.section!.through.x).toBeCloseTo(30, 6); expect(section().p.x - e.p.x).toBeCloseTo(30, 6); expect(section().p.y).toBeCloseTo(e.p.y, 6); expect(doc.views.tie(section())).toBe(kind === 'on' ? 'on' : 'line'); andBack(was); doc.undo();
    }
  });

  it('plik: linia na stałe zapisuje się w nowej wersji, a zwykła w dotychczasowej', async () => {
    await start(plate); await stepped(); expect(JSON.parse(save(doc)).version).toBe(20); doc.transact('f', (tx) => tx.replace({ ...section(), section: { ...section().section!, fixed: true } })); const text = save(doc); expect(JSON.parse(text).version).toBe(22);
    const back = new Drawing(); back.load(parse(text)); expect(JSON.stringify(snapshot(back))).toBe(state()); const bad = JSON.parse(text); bad.layouts[0].entities.find((x: { section?: unknown }) => x.section).section.fixed = 'x'; expect(parse(JSON.stringify(bad)).layouts![0]!.entities.some((x) => x.type === 'view' && x.section)).toBe(false);
  });
});
const settleModel = async () => { for (let i = 0; i < 100 && cad.active; i++) await new Promise((r) => setTimeout(r, 4)); };

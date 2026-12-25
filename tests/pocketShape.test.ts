import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { chooseHoles, holdChange } from '../src/commands/holeEdit';
import { type PocketPlan, holdPocket } from '../src/commands/pockets';
import { dimValue } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { describeHole, moveFeature } from '../src/document/features';
import { addLayout } from '../src/document/layout';
import { LOOKS, project } from '../src/document/looks';
import { inPocket, inSlot, pocketOutline, toOutline } from '../src/document/pocket';
import type { DimEnt, Draft, Feature, HoleTableEnt, LeaderEnt, Shape, SolidEnt } from '../src/document/types';
import { ovalPath } from '../src/geometry/biarc';
import { type Path, distanceTo, lengthOf, pathCurves, signedArea } from '../src/geometry/curves';
import { I3, type Mat3D, apply3, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, HoleSpot, Job, JobResult, Placed } from '../src/kernel/protocol';
import { START, planOf, specFrom, stateOf } from '../src/ui/pocketDialog';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }) });
const one = (job: unknown): Shape => runJob(oc, job as Job).shapes![0]!;
const box = (w: number, d: number, h: number) => one({ op: 'box', w, d, h });
const DOWN = { x: 0, y: 0, z: -1 };
const U = { x: 1, y: 0, z: 0 };
const mill = (s: Shape, spec: HoleSpec | undefined, spots: HoleSpot[], drop?: number[]) => one({ op: 'hole', a: at(s), ...(spec && { spec }), spots, ...(drop && { drop }) });
const path = (...pts: [number, number, number?][]): Path => ({ closed: true, pts: pts.map(([x, y, bulge]) => ({ x, y, ...(bulge && { bulge }) })) });
/** Litera L 30×20 z ramionami szerokości 8; środek układu leży w jej rogu. */
const ELL = path([-4, -4], [26, -4], [26, 4], [4, 4], [4, 16], [-4, 16]);
const shaped = (loops: Path[], depth: number | null): HoleSpec => { const b = loops[0]!.pts; const span = (k: 'x' | 'y') => Math.max(...b.map((p) => p[k])) - Math.min(...b.map((p) => p[k])); return { d: span('y'), depth, slot: { length: span('x'), r: 0, loops } }; };
const areaOf = (loops: Path[]) => loops.reduce((s, l, i) => { const a = Math.abs(signedArea(pathCurves(l))); return i ? s - a : s + a; }, 0);
const text = (f: Feature) => describeHole(f, 1, ',');

describe('kształt', () => {
  it('odległość od obrysu, wyspy i opis', () => {
    const f: Feature = { kind: 'pocket', at: { x: 0, y: 0, z: 0 }, dir: DOWN, ...shaped([path([-20, -15], [20, -15], [20, 15], [-20, 15]), path([5, 0, 1], [15, 0, 1])], 6), slot: { ...shaped([path([-20, -15], [20, -15], [20, 15], [-20, 15]), path([5, 0, 1], [15, 0, 1])], 6).slot!, u: U } };
    expect(toOutline(f, 0, 0)).toBeCloseTo(-5, 9); expect(toOutline(f, 10, 0)).toBeCloseTo(5, 9); expect(toOutline(f, 23, 19)).toBeCloseTo(5, 9); expect(inPocket(f, { x: 10, y: 0, z: -2 })).toBe(false); expect(inPocket(f, { x: -10, y: 5, z: -2 })).toBe(true);
    expect(text(f)).toBe('Kieszeń z obrysu 40×30, gł. 6'); expect(text({ ...f, depth: null })).toBe('Okno z obrysu 40×30');
  });
  it('elipsa z łuków: gładka i dokładna', () => {
    const p = ovalPath(v(3, 2), v(20, 10), 0.4); const c = pathCurves(p); const a = Math.hypot(20, 10); const area = Math.abs(signedArea(c)); expect(area).toBeCloseTo(Math.PI * a * a * 0.4, 1);
    for (let i = 0; i < 97; i++) { const t = (i / 97) * 2 * Math.PI; const q = v(3 + 20 * Math.cos(t) - 10 * 0.4 * Math.sin(t), 2 + 10 * Math.cos(t) + 20 * 0.4 * Math.sin(t)); expect(Math.min(...c.map((k) => distanceTo(k, q)))).toBeLessThan(a * 1e-4); }
  });
  it('obrót, odbicie i skala bryły zabierają kształt; z każdej strony widać go we właściwym miejscu', () => {
    const spec = shaped([ELL], 5); const f: Feature = { kind: 'pocket', at: { x: 10, y: 20, z: 7 }, dir: DOWN, ...spec, slot: { ...spec.slot!, u: U } };
    // w = dir × u, więc lokalne y biegnie w dół rysunku.
    const inside = { x: 10 + 22, y: 20, z: 5 }; const arm = { x: 10, y: 20 - 13, z: 5 }; const out = { x: 10, y: 20 + 13, z: 5 }; expect([inside, arm, out].map((p) => inPocket(f, p))).toEqual([true, true, false]);
    for (const m of [[-1, 0, 0, 0, 1, 0, 0, 0, 1, 5, 6, 7], [0, 2, 0, -2, 0, 0, 0, 0, 2, 1, 2, 3], [0, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0, 0]] as Mat3D[]) { const g = moveFeature(f, m); expect([inside, arm, out].map((p) => inPocket(g, apply3(m, p.x, p.y, p.z)))).toEqual([true, true, false]); }
    for (const look of ['top', 'bottom'] as const) { const c = pocketOutline(f, LOOKS[look]); const want = project(LOOKS[look], { x: 36, y: 24, z: 7 }); expect(Math.min(...c.map((k) => distanceTo(k, want)))).toBeCloseTo(0, 9); expect(c.reduce((s, k) => s + lengthOf(k), 0)).toBeCloseTo(100, 9); }
  });
});

describe('w silniku', () => {
  it('objętość dokładna, a usunięcie oddaje płytę', () => {
    const s0 = box(100, 60, 20); const round = path([-15, -10], [15, -10, 0.5], [15, 10], [-15, 10, -0.3]);
    for (const [loops, depth] of [[[ELL], 5], [[ELL], null], [[round], 8], [[path([-20, -15], [20, -15], [20, 15], [-20, 15]), path([5, 0, 1], [15, 0, 1])], 6], [[ovalPath(v(0, 0), v(18, 6), 0.5, 8)], 4]] as [Path[], number | null][]) {
      const s = mill(s0, shaped(loops, depth), [{ p: { x: 45, y: 30, z: 99 }, dir: DOWN, u: U }]); expect(s0.volume! - s.volume!).toBeCloseTo(areaOf(loops) * (depth ?? 20), 2); expect(s.features).toHaveLength(1); expect(s.features![0]!.slot!.loops).toHaveLength(loops.length);
      const back = mill(s, undefined, [], [1]); expect(back.volume!).toBeCloseTo(120000, 2); expect(back.edges).toHaveLength(12); expect(back.features ?? []).toEqual([]);
    }
  });
  it('otwarta z boku, zmieniona, przesunięta i obrócona', () => {
    const s0 = box(100, 60, 20); const s = mill(s0, shaped([ELL], 5), [{ p: { x: 90, y: 30, z: 99 }, dir: DOWN, u: U }]); expect(120000 - s.volume!).toBeCloseTo((14 * 8 + 8 * 12) * 5, 3); expect(mill(s, undefined, [], [1]).volume!).toBeCloseTo(120000, 3);
    const moved = mill(s, shaped([ELL], 7), [{ id: 1, p: { x: 40, y: 30, z: 20 }, dir: DOWN, u: { x: 0, y: 1, z: 0 } }]); expect(120000 - moved.volume!).toBeCloseTo(336 * 7, 3); expect(moved.features).toMatchObject([{ id: 1, depth: expect.closeTo(7, 6), at: { x: 40, y: 30, z: 20 } }]);
    // Ramię obróciło się razem z kształtem.
    expect(inPocket(moved.features![0]!, { x: 40, y: 52, z: 18 })).toBe(true); expect(inPocket(moved.features![0]!, { x: 62, y: 30, z: 18 })).toBe(false);
  });
  it('przeżywa inne operacje, a otwory w dnie zostają', () => {
    let s = mill(box(100, 60, 20), shaped([ELL], 8), [{ p: { x: 40, y: 30, z: 99 }, dir: DOWN, u: U }]); s = mill(s, { d: 5, depth: null }, [{ p: { x: 55, y: 30, z: 99 }, dir: DOWN }]);
    const low = one({ op: 'subtract', a: [at(s)], b: [at(box(200, 200, 10), shift3(-50, -50, 17))] }); expect(low.features!.find((f) => f.kind === 'pocket')).toMatchObject({ depth: expect.closeTo(5, 6), at: { z: expect.closeTo(17, 6) } });
    const only = mill(s, undefined, [], [1]); expect(only.features!.map(text)).toEqual(['Ø5']); expect(120000 - only.volume!).toBeCloseTo(Math.PI * 6.25 * 20, 2);
    expect(one({ op: 'union', a: [at(s)], b: [at(box(100, 60, 10), shift3(0, 0, 11))] }).features!.some((f) => f.kind === 'pocket')).toBe(false);
  });
  it('obrys, który się przecina, dostaje odmowę', () => { expect(() => mill(box(100, 60, 20), shaped([path([-10, -10], [10, 10], [10, -10], [-10, 10])], 5), [{ p: { x: 40, y: 34, z: 99 }, dir: DOWN, u: U }])).toThrow(/obrys/i); });
});

// ── Komenda ─────────────────────────────────────────────────────────────────

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const settle = async () => { for (let i = 0; i < 120 && cad.active; i++) await new Promise((r) => setTimeout(r, 4)); await updater.ready(); };
const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
const features = () => (solid().shape.features ?? []).map((f) => moveFeature(f, solid().m));
const draw = (...list: Draft[]) => doc.transact('d', (tx) => list.map((d) => tx.add(d).id));
const poly = (pts: [number, number, number?][]): Draft => ({ type: 'polyline', closed: true, pts: path(...pts).pts });
const L: [number, number][] = [[20, 20], [60, 20], [60, 32], [32, 32], [32, 50], [20, 50]];
const shape = async (ids: number[], plan: PocketPlan = { kind: 'shape', depth: 5 }) => { sel.replace(ids); holdPocket(plan); type('KIESZEN'); await settle(); };
const state = () => JSON.stringify(snapshot(doc));
const page = () => doc.layoutList[0]!.id;

beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View(); view.width = 1200; view.height = 800; view.center = v(60, 40); view.scale = 5;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  holdPocket(null); chooseHoles(null);
  doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: box(120, 80, 20), m: I3 }); });
});

describe('KIESZEN z obrysu w modelu', () => {
  it('frezuje dokładnie tam, gdzie obrys, a obrys zostaje', async () => {
    const ids = draw(poly(L)); await shape(ids); const [f] = features(); expect(text(f!)).toBe('Kieszeń z obrysu 40×30, gł. 5'); expect(192000 - solid().shape.volume!).toBeCloseTo((40 * 12 + 12 * 18) * 5, 3);
    for (const [x, y] of L) { const q = inSlot(f!, { x, y, z: 20 }); expect(toOutline(f!, q.x, q.y)).toBeCloseTo(0, 9); } expect(inPocket(f!, { x: 26, y: 45, z: 18 })).toBe(true); expect(inPocket(f!, { x: 50, y: 45, z: 18 })).toBe(false);
    expect(doc.entities.has(ids[0]!)).toBe(true); expect(log.at(-1)).toContain('Kieszeń z obrysu 40×30'); doc.undo(); expect(features()).toEqual([]);
  });
  it('wyspa, okrąg, elipsa i luźne linie; kilka obrysów naraz', async () => {
    await shape(draw(poly([[10, 10], [50, 10], [50, 40], [10, 40]]), { type: 'circle', c: v(30, 25), r: 5 })); expect(features()).toHaveLength(1); expect(192000 - solid().shape.volume!).toBeCloseTo((1200 - 25 * Math.PI) * 5, 2); doc.undo();
    await shape(draw({ type: 'ellipse', c: v(60, 40), major: v(20, 0), ratio: 0.5, t0: 0, t1: 2 * Math.PI })); expect(192000 - solid().shape.volume!).toBeCloseTo(Math.PI * 200 * 5, 1); /* Prawdziwa elipsa: jedna ściana, więc w 3D nie ma na niej kresek. */ expect(solid().shape.edges).toHaveLength(12 + 2); { const g = moveFeature(features()[0]!, [2, 0, 0, 0, -2, 0, 0, 0, 2, 0, 0, 0]); expect(toOutline(g, 0, 0)).toBeCloseTo(-20, 1); expect(text(features()[0]!)).toBe('Kieszeń z obrysu 40×20, gł. 5'); } { const raw = save(doc); const back = new Drawing(); back.load(parse(raw)); expect(JSON.stringify(snapshot(back))).toBe(state()); } type('USUNOTWOR', '60,40', ''); await settle(); expect(solid().shape.volume!).toBeCloseTo(192000, 2); doc.undo(); doc.undo();
    await shape(draw({ type: 'line', a: v(70, 20), b: v(100, 20) }, { type: 'line', a: v(100, 20), b: v(85, 50) }, { type: 'line', a: v(85, 50), b: v(70, 20) }, poly([[10, 10], [30, 10], [30, 30], [10, 30]])), { kind: 'shape', depth: null }); expect(features().map(text).sort()).toEqual(['Okno z obrysu 20×20', 'Okno z obrysu 30×30']); expect(192000 - solid().shape.volume!).toBeCloseTo((450 + 400) * 20, 2);
  });
  it('obrys wystający poza bryłę i odmowy', async () => {
    await shape(draw(poly([[100, 20], [140, 20], [140, 40], [100, 40]]))); expect(192000 - solid().shape.volume!).toBeCloseTo(400 * 5, 3);
    await shape(draw(poly([[300, 20], [340, 20], [340, 40]]))); expect(log.at(-1)).toContain('nie ma bryły'); expect(features()).toHaveLength(1); sel.replace(draw({ type: 'line', a: v(0, 0), b: v(5, 5) })); holdPocket({ kind: 'shape', depth: 5 }); type('KIESZEN', ''); expect(log.at(-1)).toContain('zamknięty obrys'); cad.cancel();
  });
  it('zmiana głębokości, przesunięcie, obrót, szyk i usunięcie jak przy innych kieszeniach', async () => {
    await shape(draw(poly([[10, 10], [30, 10], [30, 18], [18, 18], [18, 25], [10, 25]]))); const f0 = features()[0]!; const area = 20 * 8 + 8 * 7; const p0 = `${f0.at.x},${f0.at.y}`;
    chooseHoles({ solid: solid().id, ids: [1] }); type('EDYTUJOTWOR'); holdChange({ d: f0.d, depth: 9, slot: { length: f0.slot!.length, r: 0, loops: f0.slot!.loops! } }, true); type('EDYTUJOTWOR'); await settle(); expect(192000 - solid().shape.volume!).toBeCloseTo(area * 9, 3);
    type('SZYKOTWOROW', p0, 'P', '3', '15'); expect(log.at(-1)).toContain('nachodzi'); type('30', '2', '30', ''); await settle(); expect(features()).toHaveLength(6); expect(192000 - solid().shape.volume!).toBeCloseTo(area * 54, 2); doc.undo();
    type('PRZESUNOTWOR', p0, `${f0.at.x + 40},${f0.at.y + 20}`); await settle(); expect(inPocket(features()[0]!, { x: 53, y: 43, z: 15 })).toBe(true); const p1 = `${features()[0]!.at.x},${features()[0]!.at.y}`; type('PRZESUNOTWOR', p1, 'K', '180'); await settle(); expect(192000 - solid().shape.volume!).toBeCloseTo(area * 9, 3); expect(features()[0]!.slot!.u.x).toBeCloseTo(-1, 9);
    type('USUNOTWOR', p1, ''); await settle(); expect(features()).toEqual([]); expect(solid().shape.volume!).toBeCloseTo(192000, 3);
  });
  it('kształty zazębiające się bez styku nie są kolizją w szyku', async () => {
    // Szewrony o ramionach szerokości 4 co 6 mm: prostokąty zachodzą, same kształty nie. Co 3 mm już zachodzą.
    await shape(draw(poly([[10, 10], [14, 10], [20, 17], [14, 25], [10, 25], [16, 17]]))); const f = features()[0]!; type('SZYKOTWOROW', `${f.at.x},${f.at.y}`, 'P', '4', '3'); expect(log.at(-1)).toContain('nachodzi'); type('6', '1', ''); await settle(); expect(features()).toHaveLength(4);
  });
  it('nowy obrys w miejscu starego zachowuje numer', async () => {
    await shape(draw(poly(L))); await shape(draw(poly([[70, 30], [100, 30], [100, 60], [70, 60]])), { kind: 'shape', depth: 4, again: { solid: solid().id, ids: [1] } }); expect(features().map(text)).toEqual(['Kieszeń z obrysu 30×30, gł. 4']); expect(features()[0]!.id).toBe(1); expect(192000 - solid().shape.volume!).toBeCloseTo(900 * 4, 3);
  });
  it('plik', async () => {
    await shape(draw(poly(L))); const raw = save(doc); expect(JSON.parse(raw).version).toBe(19); const back = new Drawing(); back.load(parse(raw)); expect(JSON.stringify(snapshot(back))).toBe(state());
    for (const loops of [[], 'x', [{ closed: true, pts: [] }], [{ closed: true, pts: [{ x: 1 }] }]]) { const p = JSON.parse(raw); p.shapes[0].features[0].slot.loops = loops; expect(parse(JSON.stringify(p)).entities.some((e) => e.type === 'solid')).toBe(false); }
  });
});

describe('na rzucie', () => {
  beforeEach(async () => { const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id); /* 1:2; płyta z góry: x 170–230, y 130–170 */ type('RZUTY', 'S', '2', 'P', '200,240', 'G', '200,150', ''); await updater.ready(); });
  const paper = L.map(([x, y]) => [170 + x / 2, 130 + y / 2] as [number, number]);

  it('obrys narysowany na rzucie, opis, tabela i wymiary idą za kieszenią', async () => {
    await shape(draw(poly(paper))); const f = features()[0]!; expect(text(f)).toBe('Kieszeń z obrysu 40×30, gł. 5'); for (const [x, y] of L) { const q = inSlot(f, { x, y, z: 20 }); expect(toOutline(f, q.x, q.y)).toBeCloseTo(0, 6); }
    const E = () => [...doc.entitiesOf(page()).values()]; doc.transact('e', (tx) => { for (const e of E()) if (e.type === 'polyline') tx.erase(e.id); });
    type('OPISOTWORU', `${170 + f.at.x / 2},${130 + f.at.y / 2}`, '250,110', ''); type('TABELAOTWOROW', '', '330,280'); type('DLI', `${paper[0]![0]},${paper[0]![1]}`, `${paper[1]![0]},${paper[1]![1]}`, '190,125'); const dim = () => E().find((e): e is DimEnt => e.type === 'dim')!; const note = () => E().find((e): e is LeaderEnt => e.type === 'leader')!; const row = () => E().flatMap((e) => (e.type === 'holes' ? (e as HoleTableEnt).rows : []))[0]!;
    expect(dimValue(dim())).toBeCloseTo(40, 6); expect(note().text).toBe(text(f)); expect(row().text).toBe(text(f));
    type('PRZESUNOTWOR', `${170 + f.at.x / 2},${130 + f.at.y / 2}`, `${170 + f.at.x / 2 + 10},${130 + f.at.y / 2 + 5}`); await settle(); expect(dimValue(dim())).toBeCloseTo(40, 6); expect([dim().a.x, dim().a.y]).toEqual([expect.closeTo(paper[0]![0] + 10, 5), expect.closeTo(paper[0]![1] + 5, 5)]); expect(row().x).toBeCloseTo(f.at.x + 20, 5);
    // Nowy obrys o tych samych wierzchołkach, szerszy: wymiar rośnie razem z nim.
    const wide = paper.map(([x, y], i) => [x + (i === 1 || i === 2 ? 5 : 0), y] as [number, number]); await shape(draw(poly(wide)), { kind: 'shape', depth: 3, again: { solid: solid().id, ids: [1] } }); expect(dimValue(dim())).toBeCloseTo(50, 5); expect(note().text).toBe('Kieszeń z obrysu 50×30, gł. 3'); expect(row().text).toBe('Kieszeń z obrysu 50×30, gł. 3');
    const g = features()[0]!; const tip = note().tips[0]!; const q = inSlot(g, { x: (tip.x - 170) * 2, y: (tip.y - 130) * 2, z: 20 }); expect(toOutline(g, q.x, q.y)).toBeCloseTo(0, 3);
  });

  it('obrys wystający za brzeg rzutu frezuje to, co jest na bryle', async () => {
    // Płyta kończy się na papierze przy x = 230; środek obrysu leży już poza nią.
    await shape(draw(poly([[225, 140], [245, 140], [245, 150], [225, 150]]))); expect(192000 - solid().shape.volume!).toBeCloseTo(10 * 20 * 5, 3); expect(log.at(-1)).toContain('Wyfrezowano');
  });
});

describe('okno', () => {
  it('kieszeń z obrysu ma tylko głębokość', () => {
    expect(planOf({ ...START, kind: 'shape', through: false, depth: '6' })).toEqual({ kind: 'shape', depth: 6 }); expect(planOf({ ...START, kind: 'shape', through: true })).toEqual({ kind: 'shape', depth: null }); expect(planOf({ ...START, kind: 'shape', through: false, depth: '' })).toMatchObject({ at: 'depth' });
    const was = shaped([ELL], 5); expect(stateOf(was)).toMatchObject({ kind: 'shape', depth: '5', through: false }); expect(specFrom({ ...stateOf(was), depth: '8' }, was)).toEqual({ ...was, depth: 8 }); expect(specFrom({ ...stateOf(was), through: true }, was)).toEqual({ ...was, depth: null });
  });
});

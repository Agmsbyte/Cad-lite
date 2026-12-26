import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { chooseHoles, holdChange } from '../src/commands/holeEdit';
import { holdHole } from '../src/commands/holes';
import { type PocketPlan, holdPocket } from '../src/commands/pockets';
import { dimValue } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { describeHole, moveFeature } from '../src/document/features';
import { setOf } from '../src/document/holePattern';
import { addLayout } from '../src/document/layout';
import { inSlot, toOutline } from '../src/document/pocket';
import type { DimEnt, Draft, Feature, LeaderEnt, Shape, SolidEnt } from '../src/document/types';
import type { Path } from '../src/geometry/curves';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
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
const UP = { x: 0, y: 0, z: 1 };
const DOWN = { x: 0, y: 0, z: -1 };
const U = { x: 1, y: 0, z: 0 };
const work = (s: Shape, spec: HoleSpec | undefined, spots: HoleSpot[], drop?: number[]) => one({ op: 'hole', a: at(s), ...(spec && { spec }), spots, ...(drop && { drop }) });
const path = (...pts: [number, number, number?][]): Path => ({ closed: true, pts: pts.map(([x, y, bulge]) => ({ x, y, ...(bulge && { bulge }) })) });
const disc = (r: number, x = 0, y = 0): Path => path([x - r, y, 1], [x + r, y, 1]);
const ELL = path([-4, -4], [26, -4], [26, 4], [4, 4], [4, 16], [-4, 16]);
const boss = (loops: Path[], h: number): HoleSpec => { const span = (k: 'x' | 'y') => { const l = loops[0]!.pts; const s = Math.max(...l.map((p) => p[k])) - Math.min(...l.map((p) => p[k])); return s || Math.max(...l.map((p) => p.x)) - Math.min(...l.map((p) => p.x)); }; return { boss: true, d: span('y'), depth: h, slot: { length: span('x'), r: 0, loops } }; };
const put = (s: Shape, spec: HoleSpec, x: number, y: number, id?: number) => work(s, spec, [{ p: { x, y, z: id ? 20 : 99 }, dir: UP, u: U, ...(id && { id }) }]);
const drill = (s: Shape, spec: HoleSpec, x: number, y: number, up = false) => work(s, spec, [{ p: { x, y, z: up ? -99 : 99 }, dir: up ? UP : DOWN }]);
const text = (f: Feature) => describeHole(f, 1, ',');
const names = (s: Shape) => (s.features ?? []).map(text).sort();
const PLATE = 120000;

describe('w silniku', () => {
  it('objętość, opis i usunięcie, także z otworem w obrysie', () => {
    const s0 = box(100, 60, 20);
    for (const [loops, h, area, name] of [[[ELL], 8, 336, 'Nadlew z obrysu 30×20, wys. 8'], [[disc(10)], 6, Math.PI * 100, 'Nadlew Ø20, wys. 6'], [[disc(12), disc(5)], 7, Math.PI * 119, 'Nadlew Ø24, wys. 7']] as [Path[], number, number, string][]) {
      const s = put(s0, boss(loops, h), 45, 30); expect(s.volume! - PLATE).toBeCloseTo(area * h, 2); expect(names(s)).toEqual([name]); expect(s.features![0]).toMatchObject({ kind: 'boss', dir: { z: 1 }, at: { z: expect.closeTo(20, 6) } });
      const back = work(s, undefined, [], [1]); expect(back.volume!).toBeCloseTo(PLATE, 3); expect(back.edges).toHaveLength(12); expect(back.features ?? []).toEqual([]);
    }
  });
  it('przy krawędzi, równo z nią i poza nią', () => {
    const s0 = box(100, 60, 20); const flush = put(s0, boss([path([-10, -10], [10, -10], [10, 10], [-10, 10])], 5), 90, 30); expect(flush.volume!).toBeCloseTo(PLATE + 2000, 3); expect(names(flush)).toHaveLength(1); const a = work(flush, undefined, [], [1]); expect(a.volume!).toBeCloseTo(PLATE, 3); expect(a.edges).toHaveLength(12);
    const over = put(s0, boss([path([-10, -10], [20, -10], [20, 10], [-10, 10])], 5), 90, 30); expect(over.volume!).toBeCloseTo(PLATE + 3000, 3); const b = work(over, undefined, [], [1]); expect(b.volume!).toBeCloseTo(PLATE, 3); expect(b.edges).toHaveLength(12);
  });
  it('na wałku dochodzi do powierzchni, a po usunięciu wałek jest cały', () => {
    const shaft = one({ op: 'intersect', a: [{ brep: one({ op: 'cylinder', r: 15, h: 100 }).brep!, m: [0, 0, -1, 0, 1, 0, 1, 0, 0, 0, 0, 0] }], b: [at(box(90, 60, 60), shift3(0, -30, -30))] }); const s = put(shaft, boss([disc(5)], 6), 45, 0);
    let gap = 0; const N = 400; for (let i = 0; i < N; i++) { const y = -5 + (10 * (i + 0.5)) / N; gap += (15 - Math.sqrt(225 - y * y)) * 2 * Math.sqrt(25 - y * y) * (10 / N); }
    expect(s.volume! - shaft.volume!).toBeCloseTo(Math.PI * 25 * 6 + gap, 1); expect(s.features![0]!.at.z).toBeCloseTo(15, 6); const back = work(s, undefined, [], [1]); expect(back.volume!).toBeCloseTo(shaft.volume!, 2); expect(back.edges).toHaveLength(shaft.edges!.length);
    expect(() => put(shaft, boss([path([-5, -20], [5, -20], [5, 20], [-5, 20])], 6), 45, 0)).toThrow(/krzywej/);
  });
  it('otwór w nadlewie zostaje przy zmianie wysokości i jedzie razem z nadlewem', () => {
    const ring = Math.PI * (100 - 9); let s = drill(put(box(100, 60, 20), boss([disc(10)], 8), 40, 30), { d: 6, depth: null }, 40, 30); expect(s.volume!).toBeCloseTo(PLATE + ring * 8 - Math.PI * 9 * 20, 2); const hole = s.features!.find((f) => f.kind === 'hole')!.id;
    s = put(s, boss([disc(10)], 12), 40, 30, 1); expect(names(s)).toEqual(['Nadlew Ø20, wys. 12', 'Ø6']); expect(s.volume!).toBeCloseTo(PLATE + ring * 12 - Math.PI * 9 * 20, 2); expect(s.features!.find((f) => f.kind === 'hole')).toMatchObject({ id: hole, depth: null, at: { z: expect.closeTo(32, 6) } });
    s = put(s, boss([disc(10)], 12), 60, 35, 1); expect(s.volume!).toBeCloseTo(PLATE + ring * 12 - Math.PI * 9 * 20, 2); expect(s.features!.find((f) => f.id === hole)!.at).toMatchObject({ x: expect.closeTo(60, 6), y: expect.closeTo(35, 6), z: expect.closeTo(32, 6) });
    const flat = work(s, undefined, [], [1]); expect(names(flat)).toEqual(['Ø6']); expect(flat.volume!).toBeCloseTo(PLATE - Math.PI * 9 * 20, 2);
    // Ślepy otwór z gwintem zachowuje głębokość liczoną od czoła nadlewu.
    let t = drill(put(box(100, 60, 20), boss([disc(10)], 8), 40, 30), { d: 5, depth: 15, thread: { name: 'M6', d: 6, core: 5, length: 12 } }, 40, 30); const was = names(t); t = put(t, boss([disc(10)], 10), 40, 30, 1); expect(names(t).filter((x) => x.startsWith('M6'))).toEqual(was.filter((x) => x.startsWith('M6'))); expect(t.features!.find((f) => f.thread)).toMatchObject({ depth: expect.closeTo(15, 6), at: { z: expect.closeTo(30, 6) } });
  });
  it('usunięcie nadlewu z otworami, także na wałku: ślepy znika, a głębszy zostaje w bryle', () => {
    const shaft = one({ op: 'intersect', a: [{ brep: one({ op: 'cylinder', r: 15, h: 100 }).brep!, m: [0, 0, -1, 0, 1, 0, 1, 0, 0, 0, 0, 0] }], b: [at(box(90, 60, 60), shift3(0, -30, -30))] }); const s = drill(put(shaft, boss([disc(6)], 8), 45, 0), { d: 4, depth: 5 }, 45, 0); expect(names(s)).toHaveLength(2); const back = work(s, undefined, [], [s.features!.find((f) => f.kind === 'boss')!.id!]); expect(names(back)).toEqual([]); expect(back.volume!).toBeCloseTo(shaft.volume!, 2);
    const deep = drill(put(box(100, 60, 20), boss([disc(10)], 8), 40, 30), { d: 5, depth: 15, flat: true, head: { kind: 'bore', d: 9, depth: 3 }, thread: { name: 'M6', d: 6, core: 5, length: 9 } }, 40, 30); const id = deep.features!.find((f) => f.kind === 'hole')!.id; const low = work(deep, undefined, [], [1]); expect(low.volume!).toBeCloseTo(PLATE - Math.PI * 6.25 * 7, 2); expect(low.features).toMatchObject([{ id, depth: expect.closeTo(7, 6), at: { z: expect.closeTo(20, 6) }, thread: { length: expect.closeTo(4, 6) } }]); expect(low.features![0]!.head).toBeUndefined();
  });
  it('na istniejącym otworze: otwór przechodzi przez nadlew, z pogłębieniem na czole', () => {
    const ring = Math.PI * (100 - 9); const s = put(drill(box(100, 60, 20), { d: 6, depth: null }, 40, 30), boss([disc(10)], 8), 40, 30); expect(s.volume!).toBeCloseTo(PLATE + ring * 8 - Math.PI * 9 * 20, 2); expect(s.features!.find((f) => f.kind === 'hole')).toMatchObject({ depth: null, at: { z: expect.closeTo(28, 6) } });
    const under = put(drill(box(100, 60, 20), { d: 6, depth: null }, 40, 30, true), boss([disc(10)], 8), 40, 30); expect(under.volume!).toBeCloseTo(PLATE + ring * 8 - Math.PI * 9 * 20, 2);
    const sunk = put(drill(box(100, 60, 20), { d: 6, depth: null, head: { kind: 'bore', d: 11, depth: 4 } }, 40, 30), boss([disc(10)], 8), 40, 30); expect(sunk.volume!).toBeCloseTo(PLATE + Math.PI * 100 * 8 - Math.PI * 9 * 24 - Math.PI * 30.25 * 4, 2); expect(names(sunk)).toHaveLength(2);
    // Otwór obok nadlewu i otwór w zagłębieniu obrysu zostają bez zmian.
    const free = put(drill(drill(box(100, 60, 20), { d: 6, depth: null }, 80, 30), { d: 4, depth: 5 }, 40, 30), boss([disc(12), disc(6)], 8), 40, 30); expect(free.features!.filter((f) => f.kind === 'hole').map((f) => Math.round(f.at.z * 1e6) / 1e6)).toEqual([20, 20]);
  });
  it('przeżywa inne operacje i znika, gdy go zalano', () => {
    const s = put(box(100, 60, 20), boss([disc(10)], 8), 40, 30); const low = one({ op: 'subtract', a: [at(s)], b: [at(box(200, 200, 10), shift3(-50, -50, 25))] }); expect(names(low)).toEqual(['Nadlew Ø20, wys. 5']);
    const thick = one({ op: 'union', a: [at(s)], b: [at(box(100, 60, 2), shift3(0, 0, 20))] }); expect(names(thick)).toEqual(['Nadlew Ø20, wys. 6']); expect(thick.features![0]!.at.z).toBeCloseTo(22, 6); expect(names(one({ op: 'union', a: [at(s)], b: [at(box(100, 60, 20), shift3(0, 0, 15))] }))).toEqual([]);
  });
  it('nadlew zlany z żebrem daje się zdjąć dokładnie albo wcale', () => {
    const rib = one({ op: 'union', a: [at(box(100, 60, 20))], b: [at(box(100, 6, 12), shift3(0, 27, 20))] }); const v0 = rib.volume!; const s = put(rib, boss([disc(10)], 8), 40, 42); expect(s.volume!).toBeGreaterThan(v0);
    try { expect(work(s, undefined, [], [1]).volume!).toBeCloseTo(v0, 2); } catch (e) { expect((e as Error).message).toMatch(/nadlewu/); }
  });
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
const raise = async (ids: number[], plan: PocketPlan = { kind: 'shape', depth: 8, boss: true }) => { sel.replace(ids); holdPocket(plan); type('NADLEW'); await settle(); };
const vol = () => solid().shape.volume!;
const state = () => JSON.stringify(snapshot(doc));

beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View(); view.width = 1200; view.height = 800; view.center = v(60, 40); view.scale = 5;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  holdPocket(null); chooseHoles(null); holdHole(null);
  doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: box(120, 80, 20), m: I3 }); });
});

describe('NADLEW', () => {
  it('rośnie dokładnie nad obrysem', async () => {
    await raise(draw(poly(L))); const [f] = features(); expect(text(f!)).toBe('Nadlew z obrysu 40×30, wys. 8'); expect(vol() - 192000).toBeCloseTo((480 + 216) * 8, 3); for (const [x, y] of L) { const q = inSlot(f!, { x, y, z: 20 }); expect(toOutline(f!, q.x, q.y)).toBeCloseTo(0, 9); }
    expect(log.at(-1)).toContain('Nadlew z obrysu 40×30'); expect(log.at(-1)).not.toContain('frez'); doc.undo(); expect(features()).toEqual([]);
  });
  it('zmiana wysokości, ruch z otworem, obrót, szyk, nowy obrys i usunięcie', async () => {
    await raise(draw({ type: 'circle', c: v(30, 30), r: 9 })); holdHole({ d: 5, depth: null }); type('OTWOR', '30,30', ''); await settle(); const ring = Math.PI * (81 - 6.25); expect(vol()).toBeCloseTo(192000 + ring * 8 - Math.PI * 6.25 * 20, 2);
    const b = () => features().find((f) => f.kind === 'boss')!; chooseHoles({ solid: solid().id, ids: [b().id!] }); type('EDYTUJOTWOR'); holdChange({ boss: true, d: b().d, depth: 11, slot: { length: b().slot!.length, r: 0, loops: b().slot!.loops! } }, true); type('EDYTUJOTWOR'); await settle(); expect(vol()).toBeCloseTo(192000 + ring * 11 - Math.PI * 6.25 * 20, 2);
    // Kliknięcie w otwór wskazuje otwór, a obok niego nadlew.
    type('PRZESUNOTWOR', '36,30', '50,45'); await settle(); expect(features().map((f) => [f.kind, Math.round(f.at.x), Math.round(f.at.y)]).sort()).toEqual([['boss', 50, 45], ['hole', 50, 45]]); expect(vol()).toBeCloseTo(192000 + ring * 11 - Math.PI * 6.25 * 20, 2);
    type('USUNOTWOR', '50,45', ''); await settle(); expect(features().map((f) => f.kind)).toEqual(['boss']); type('SZYKOTWOROW', '50,45', 'P', '2', '30', '1', ''); await settle(); expect(features()).toHaveLength(2); expect(setOf(features(), b().id!)?.members).toHaveLength(2); expect(vol()).toBeCloseTo(192000 + Math.PI * 81 * 22, 2); type('USUNOTWOR', '50,45', ''); await settle();
    doc.undo(); doc.undo(); await raise(draw(poly([[70, 10], [100, 10], [100, 30], [70, 30]])), { kind: 'shape', depth: 5, boss: true, again: { solid: solid().id, ids: [b().id!] } }); expect(features().map(text)).toEqual(['Nadlew z obrysu 30×20, wys. 5']); expect(vol()).toBeCloseTo(192000 + 3000, 3);
  });
  it('kopie szyku stają nad otworami, a otwory przechodzą przez nie', async () => {
    holdHole({ d: 5, depth: null }); type('OTWOR', '20,20', '60,20', ''); await settle(); await raise(draw({ type: 'circle', c: v(20, 20), r: 8 })); expect(features().find((f) => f.kind === 'boss')!.at).toMatchObject({ x: expect.closeTo(20, 9), y: expect.closeTo(20, 9), z: expect.closeTo(20, 6) }); type('SZYKOTWOROW', '26,20', 'P', '2', '40', '1', ''); await settle(); expect(features().filter((f) => f.kind === 'boss')).toHaveLength(2); expect(vol()).toBeCloseTo(192000 + 2 * (Math.PI * (64 - 6.25) * 8 - Math.PI * 6.25 * 20), 2);
  });
  it('na rzucie: obrys, opis i wymiar idą za nadlewem; plik', async () => {
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id); type('RZUTY', 'S', '1', 'P', '200,240', 'G', '200,140', ''); await updater.ready(); await raise(draw(poly(L.map(([x, y]) => [140 + x, 100 + y])))); const f = features()[0]!; expect(text(f)).toBe('Nadlew z obrysu 40×30, wys. 8'); const E = () => [...doc.entities.values()]; doc.transact('e', (tx) => { for (const e of E()) if (e.type === 'polyline') tx.erase(e.id); });
    type('OPISOTWORU', `${140 + f.at.x},${100 + f.at.y}`, '280,90', ''); const note = () => E().find((e): e is LeaderEnt => e.type === 'leader')!; expect(note().text).toBe(text(f)); type('DLI', '160,250', '160,258', '130,254'); const dim = () => E().find((e): e is DimEnt => e.type === 'dim')!; expect(dimValue(dim())).toBeCloseTo(8, 6);
    chooseHoles({ solid: solid().id, ids: [f.id!] }); type('EDYTUJOTWOR'); holdChange({ boss: true, d: f.d, depth: 12, slot: { length: f.slot!.length, r: 0, loops: f.slot!.loops! } }, true); type('EDYTUJOTWOR'); await settle(); expect(note().text).toBe('Nadlew z obrysu 40×30, wys. 12'); expect(dimValue(dim())).toBeCloseTo(12, 6);
    type('TABELAOTWOROW', ''); expect(log.at(-1)).toMatch(/żadnego otworu/); cad.cancel();
    const raw = save(doc); expect(JSON.parse(raw).version).toBe(21); const back = new Drawing(); back.load(parse(raw)); expect(JSON.stringify(snapshot(back))).toBe(state()); const bad = JSON.parse(raw); bad.shapes[0].features[0].depth = null; expect(parse(JSON.stringify(bad)).entities.some((e) => e.type === 'solid')).toBe(false);
  });
  it('odmowa poza bryłą i okno', async () => {
    await raise(draw(poly([[300, 20], [340, 20], [340, 40]]))); expect(log.at(-1)).toContain('nie ma bryły'); expect(features()).toEqual([]);
    expect(planOf({ ...START, kind: 'shape', boss: true, through: true, depth: '6' })).toEqual({ kind: 'shape', depth: 6, boss: true }); expect(planOf({ ...START, kind: 'shape', boss: true, depth: '0' })).toMatchObject({ at: 'depth', wrong: expect.stringContaining('wysokość') }); const was = boss([ELL], 5); expect(stateOf(was)).toMatchObject({ kind: 'shape', boss: true, depth: '5' }); expect(specFrom({ ...stateOf(was), depth: '9' }, was)).toEqual({ ...was, depth: 9 });
  });
});

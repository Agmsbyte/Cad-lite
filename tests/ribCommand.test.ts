import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { chooseHoles, holdChange } from '../src/commands/holeEdit';
import { holdHole } from '../src/commands/holes';
import { type PocketPlan, holdPocket } from '../src/commands/pockets';
import { Drawing } from '../src/document/document';
import { describeHole, moveFeature } from '../src/document/features';
import { setOf } from '../src/document/holePattern';
import { addLayout } from '../src/document/layout';
import { ribSpec } from '../src/document/pocket';
import type { Draft, Feature, LeaderEnt, Shape, SolidEnt } from '../src/document/types';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { Job, JobResult, Placed } from '../src/kernel/protocol';
import { START, planOf, specFrom, stateOf } from '../src/ui/pocketDialog';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const one = (job: unknown): Shape => runJob(oc, job as Job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }) });
const deg = (a: number) => (a * Math.PI) / 180;
const text = (f: Feature) => describeHole(f, 1, ',');
/** Płyta 120×80×10 ze ścianą wysoką na 50 i okrągłym nadlewem Ø20 pośrodku. */
const part = () => { const b = (w: number, d: number, h: number) => one({ op: 'box', w, d, h }); const l = one({ op: 'union', a: [at(b(120, 80, 10))], b: [at(b(10, 80, 50))] }); return one({ op: 'union', a: [at(l)], b: [at(one({ op: 'cylinder', r: 10, h: 30 }), shift3(70, 40, 10))] }); };

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater; let shown: string[]; let v0: number;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const settle = async () => { for (let i = 0; i < 200 && cad.active; i++) await new Promise((r) => setTimeout(r, 4)); await updater.ready(); };
/** Między żebrami silnik liczy bryłę, więc na pytanie trzeba poczekać. */
const type = async (...rows: string[]) => { for (const r of rows) { for (let i = 0; i < 200 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 4)); cad.submit(r); } await settle(); };
const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
const features = () => (solid().shape.features ?? []).map((f) => moveFeature(f, solid().m));
const draw = (...list: Draft[]) => doc.transact('d', (tx) => list.map((d) => tx.add(d).id));
const vol = () => solid().shape.volume! - v0;
const state = () => JSON.stringify(snapshot(doc));
const PLAN: PocketPlan = { kind: 'rib', d: 6, h: [30, 0] };

beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = []; shown = [];
  const view = new View(); view.width = 1200; view.height = 800; view.center = v(60, 40); view.scale = 5;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (n: string) => { shown.push(n); }, changed: () => {}, solve }, COMMANDS);
  holdPocket(null); chooseHoles(null); holdHole(null);
  const s = part(); v0 = s.volume!; doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: s, m: I3 }); });
});

describe('ZEBRO', () => {
  it('bez wymiarów otwiera okno, a potem dwa punkty dają żebro', async () => {
    await type('ZEBRO'); expect(shown).toEqual(['rib']); const was = state(); holdPocket(PLAN); await type('ZEBRO', '10,15', '50,15', ''); expect(features().map(text)).toEqual(['Żebro 6×40, wys. 30/0']); expect(vol()).toBeCloseTo((40 * 30 / 2) * 6, 3); expect(log.at(-1)).toBe('Dodano: Żebro 6×40, wys. 30/0'); doc.undo(); expect(state()).toBe(was);
  });
  it('kilka po kolei w jednym kroku cofania', async () => {
    const was = state(); holdPocket(PLAN); await type('ZEBRO', '10,15', '50,15', '10,65', '40,65', ''); expect(features().map(text)).toEqual(['Żebro 6×40, wys. 30/0', 'Żebro 6×30, wys. 30/0']); expect(vol()).toBeCloseTo((40 + 30) * 15 * 6, 3); doc.undo(); expect(state()).toBe(was);
  });
  it('z narysowanych linii: każdy odcinek to osobne żebro, a rysunek zostaje', async () => {
    const ids = draw({ type: 'line', a: v(10, 15), b: v(50, 15) }, { type: 'polyline', closed: false, pts: [v(10, 65), v(25, 65), v(40, 65), v(40, 20)] }); sel.replace(ids); holdPocket({ kind: 'rib', d: 4, h: [12, 12], draft: deg(1) }); await type('ZEBRO'); expect(features()).toHaveLength(3); expect(features().map(text).every((t) => /^Żebro 4×\d+, wys\. 12, poch\. 1°$/.test(t))).toBe(true); expect([...doc.entities.values()].filter((e) => e.type !== 'solid')).toHaveLength(2);
  });
  it('od środka nadlewu, potem szyk wokół niego, zmiana, przesunięcie i usunięcie', async () => {
    holdPocket({ kind: 'rib', d: 5, h: [20, 0] }); await type('ZEBRO', '70,40', '100,40', ''); const [f] = features(); expect(text(f!)).toBe('Żebro 5×20, wys. 20/0'); expect(f!.at).toMatchObject({ x: expect.closeTo(90, 6), y: expect.closeTo(40, 6) }); const single = vol();
    await type('SZYKOTWOROW', '90,40', 'K', '70,40', '4', ''); expect(features()).toHaveLength(4); expect(vol()).toBeCloseTo(single * 4, 1); expect(setOf(features(), f!.id!)?.members).toHaveLength(4); await type('USUNOTWOR', '70,60', ''); expect(features()).toHaveLength(3); doc.undo(); doc.undo(); expect(features()).toHaveLength(1);
    chooseHoles({ solid: solid().id, ids: [f!.id!] }); await type('EDYTUJOTWOR'); expect(shown.at(-1)).toBe('hole-edit'); holdChange(ribSpec(f!.slot!.length, 8, [10, 10]), true); await type('EDYTUJOTWOR'); expect(features().map(text)).toEqual(['Żebro 8×20, wys. 10']); expect(features()[0]!.id).toBe(f!.id);
    await type('PRZESUNOTWOR', '90,40', '90,15'); expect(features()[0]!.at).toMatchObject({ x: expect.closeTo(90, 6), y: expect.closeTo(15, 6) }); expect(vol()).toBeCloseTo(20 * 8 * 10, 2); await type('USUNOTWOR', '90,15', ''); expect(features()).toEqual([]); expect(vol()).toBeCloseTo(0, 2);
  });
  it('na rzucie z góry, z opisem, i w pliku', async () => {
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id); await type('RZUTY', 'S', '1', 'G', '200,140', ''); await updater.ready(); holdPocket(PLAN); await type('ZEBRO', '150,115', '190,115', ''); const [f] = features(); expect(text(f!)).toBe('Żebro 6×40, wys. 30/0'); expect(f!.at.y).toBeCloseTo(15, 6);
    await type('OPISOTWORU', '170,115', '280,90', ''); const note = () => [...doc.entities.values()].find((e): e is LeaderEnt => e.type === 'leader')!; expect(note().text).toBe('Żebro 6×40, wys. 30/0'); chooseHoles({ solid: solid().id, ids: [f!.id!] }); await type('EDYTUJOTWOR'); holdChange(ribSpec(40, 6, [30, 10]), true); await type('EDYTUJOTWOR'); expect(note().text).toBe('Żebro 6×40, wys. 30/10');
    const raw = save(doc); expect(JSON.parse(raw).version).toBe(23); const back = new Drawing(); back.load(parse(raw)); expect(JSON.stringify(snapshot(back))).toBe(state());
    for (const [k, x] of [['rib', { h: [1] }], ['rib', { h: [-1, 3] }], ['rib', { h: [5, 5], lap: 'x' }], ['draft', 0], ['draft', 2], ['draft', 'x']] as const) { const bad = JSON.parse(raw); bad.shapes[0].features[0].slot[k] = x; expect(parse(JSON.stringify(bad)).entities.some((e) => e.type === 'solid')).toBe(false); }
  });
  it('linia poza bryłą i za krótka', async () => { holdPocket(PLAN); await type('ZEBRO', '300,15', '340,15', ''); expect(log.at(-1)).toContain('nie ma bryły'); expect(features()).toEqual([]); holdPocket(PLAN); await type('ZEBRO', '20,15', '20,15', ''); expect(features()).toEqual([]); });
});

describe('pochylenie w oknie i komendach', () => {
  it('nadlew i kieszeń z obrysu', async () => {
    const ids = draw({ type: 'circle', c: v(100, 20), r: 9 }); sel.replace(ids); holdPocket({ kind: 'shape', depth: 8, boss: true, draft: deg(5) }); await type('NADLEW'); expect(features().map(text)).toEqual(['Nadlew Ø18, wys. 8, poch. 5°']); const raw = save(doc); expect(JSON.parse(raw).version).toBe(23); expect(parse(raw).entities.some((e) => e.type === 'solid')).toBe(true); doc.undo();
    sel.replace(ids); holdPocket({ kind: 'shape', depth: 5, draft: deg(3) }); await type('KIESZEN'); expect(features().map(text)).toEqual(['Kieszeń z obrysu 18×18, gł. 5, poch. 3°']);
  });
  it('okno: pola, granice i zmiana gotowego', () => {
    const b = { ...START, kind: 'shape' as const, boss: true as const, depth: '6' }; expect(planOf({ ...b, draft: '2,5' })).toEqual({ kind: 'shape', depth: 6, boss: true, draft: deg(2.5) }); expect(planOf({ ...b, draft: '' })).toEqual({ kind: 'shape', depth: 6, boss: true }); expect(planOf({ ...b, draft: '0' })).toEqual({ kind: 'shape', depth: 6, boss: true }); for (const x of ['-1', '61', 'abc']) expect(planOf({ ...b, draft: x })).toMatchObject({ at: 'draft' });
    expect(planOf({ ...START, kind: 'rect', d: '20', length: '40', r: '2', depth: '5', draft: '3' })).toEqual({ kind: 'free', spec: { d: 20, depth: 5, slot: { length: 40, r: 2, draft: deg(3) } } }); expect(planOf({ ...START, kind: 'rect', d: '20', length: '40', r: '2', through: true, draft: '3' })).toEqual({ kind: 'free', spec: { d: 20, depth: null, slot: { length: 40, r: 2 } } });
    const r = { ...START, rib: true as const, d: '6', depth: '30', rise: '0', draft: '' }; expect(planOf(r)).toEqual({ kind: 'rib', d: 6, h: [30, 0] }); expect(planOf({ ...r, draft: '1' })).toEqual({ kind: 'rib', d: 6, h: [30, 0], draft: deg(1) }); expect(planOf({ ...r, d: '0' })).toMatchObject({ at: 'd' }); expect(planOf({ ...r, depth: '-1' })).toMatchObject({ at: 'depth' }); expect(planOf({ ...r, depth: '0' })).toMatchObject({ at: 'depth' }); expect(planOf({ ...r, rise: '' })).toMatchObject({ at: 'rise' });
    const spec = ribSpec(40, 6, [30, 10], deg(2)); expect(stateOf(spec)).toMatchObject({ rib: true, d: '6', depth: '30', rise: '10', draft: '2' }); expect(specFrom({ ...stateOf(spec), rise: '5', draft: '' }, spec)).toEqual(ribSpec(40, 6, [30, 5]));
    const was = { d: 20, depth: 5, slot: { length: 40, r: 2, draft: deg(3) } }; expect(stateOf(was)).toMatchObject({ kind: 'rect', draft: '3' }); expect(specFrom({ ...stateOf(was), depth: '6' }, was)).toEqual({ ...was, depth: 6 });
  });
});

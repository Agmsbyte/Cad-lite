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
import { hubLap } from '../src/document/keys';
import { addLayout } from '../src/document/layout';
import { inSlot, toOutline } from '../src/document/pocket';
import type { DimEnt, Feature, HoleTableEnt, LeaderEnt, SolidEnt } from '../src/document/types';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { Job, JobResult } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const settle = async () => { for (let i = 0; i < 100 && cad.active; i++) await new Promise((r) => setTimeout(r, 5)); await updater.ready(); };
/** Polecenie najpierw pyta silnik o wałki, więc na pytania trzeba poczekać. */
const answer = async (...rows: string[]) => { for (const r of rows) { for (let i = 0; i < 60 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 5)); cad.submit(r); } };
const mill = async (plan: PocketPlan, ...rows: string[]) => { holdPocket(plan); type('KIESZEN'); await answer(...rows, ''); await settle(); };
const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
const features = () => (solid().shape.features ?? []).map((f) => moveFeature(f, solid().m));
const text = (f: Feature) => describeHole(f, 1, ',');
const xy = (f: Feature) => [Math.round(f.at.x * 1e4) / 1e4, Math.round(f.at.y * 1e4) / 1e4];
const free = (length: number, d: number, depth: number | null, r = d / 2): PocketPlan => ({ kind: 'free', spec: { d, depth, slot: { length, r } } });
const page = () => doc.layoutList[0]!.id;
const set = (e: SolidEnt['shape'], m: Mat3D = I3) => doc.transact('t', (tx) => { for (const x of [...doc.entitiesOf(0).values()]) tx.erase(x.id); tx.add({ type: 'solid', shape: e, m }); });
const box = (w: number, d: number, h: number) => runJob(oc, { op: 'box', w, d, h }).shapes![0]!;
const cyl = (r: number, h: number) => runJob(oc, { op: 'cylinder', r, h }).shapes![0]!;
const LYING: Mat3D = [0, 0, -1, 0, 1, 0, 1, 0, 0, 0, 0, 0];

beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = [];
  const view = new View(); view.width = 1200; view.height = 800; view.center = v(60, 40); view.scale = 5;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  holdHole(null); holdPocket(null); chooseHoles(null);
  set(box(120, 80, 20));
});

describe('KIESZEN w modelu', () => {
  it('rowek i kieszeń w płycie, także pod kątem', async () => {
    await mill(free(30, 8, 5), '40,30');
    expect(features().map(text)).toEqual(['Rowek 8×30, gł. 5']); expect(xy(features()[0]!)).toEqual([40, 30]); expect(features()[0]!.slot!.u).toMatchObject({ x: 1, y: 0 });
    await mill(free(40, 20, 10, 4), 'A', '30', '80,50'); const f = features()[1]!; expect(text(f)).toBe('Kieszeń 40×20, R4, gł. 10'); expect(f.slot!.u).toMatchObject({ x: expect.closeTo(Math.cos(Math.PI / 6), 9), y: expect.closeTo(0.5, 9) });
    expect(log.at(-1)).toContain('Kieszeń 40×20'); doc.undo(); expect(features()).toHaveLength(1);
  });

  it('wpust dobiera się do wałka i staje na jego osi', async () => {
    set(cyl(15, 120), LYING);
    // Wskazanie 3 mm obok osi: rowek i tak jest na osi i wzdłuż niej.
    await mill({ kind: 'key', b: null, t: null, length: 40 }, '60,3');
    const [f] = features(); expect(text(f!)).toBe('Rowek pod wpust 8×40, gł. 4'); expect(xy(f!)).toEqual([60, 0]); expect(Math.abs(f!.slot!.u.x)).toBeCloseTo(1, 9);
  });

  it('bez wałka automatyczny wpust prosi o wymiary, a z wymiarami działa też na płycie', async () => {
    holdPocket({ kind: 'key', b: null, t: null, length: 40 }); type('KIESZEN'); await answer('40,30'); expect(log.at(-1)).toContain('wałek'); cad.cancel();
    await mill({ kind: 'key', b: 8, t: 4, length: 30 }, '40,30'); expect(features().map(text)).toEqual(['Rowek pod wpust 8×30, gł. 4']);
  });

  it('rowek w piaście wskazuje się przez otwór', async () => {
    set(runJob(oc, { op: 'subtract', a: [{ brep: cyl(40, 25).brep!, m: I3 }], b: [{ brep: cyl(15, 60).brep!, m: shift3(0, 0, -10) }] }).shapes![0]!);
    await mill({ kind: 'hub', b: null, t: null }, '2,1');
    const [f] = features(); expect(text(f!)).toBe('Rowek w piaście 8×3,3'); expect(f!.slot!.u).toMatchObject({ x: expect.closeTo(0, 9), y: expect.closeTo(1, 9) }); expect(f!.at.y).toBeGreaterThan(15);
    // Zmiana głębokości trzyma się ściany otworu.
    const before = solid().shape.volume!; chooseHoles({ solid: solid().id, ids: [f!.id!] }); type('EDYTUJOTWOR');
    holdChange({ d: 10, depth: null, slot: { length: 4 + hubLap(15, 10), r: 0, use: 'hub', bore: 15 } }, true); type('EDYTUJOTWOR'); await settle();
    const g = features()[0]!; expect(solid().shape.volume!).toBeLessThan(before); expect(text(g)).toBe('Rowek w piaście 10×4'); expect(g.at.y + g.slot!.length / 2).toBeCloseTo(19, 6);
  });

  it('rowek w piaście idzie za swoim otworem', async () => {
    set(cyl(40, 25)); holdHole({ d: 30, depth: null }); type('OTWOR', '0,0', ''); await settle();
    await mill({ kind: 'hub', b: null, t: null }, '2,1'); const hub = () => features().find((f) => f.kind === 'pocket')!; const outer = () => { const f = hub(); return f.slot!.u.x * f.at.x + f.slot!.u.y * f.at.y + f.slot!.length / 2; }; const inner = () => outer() - hub().slot!.length;
    const [id, disc] = [hub().id!, Math.PI * 1600 * 25];
    /** Pole rowka poza otworem o promieniu r. */
    const slot = (r: number) => { const h = 4; const seg = h * Math.sqrt(r * r - h * h) + r * r * Math.asin(h / r); return 8 * (r + 3.3) - seg; };
    // Głębokość liczy się od ściany otworu także po zmianie średnicy, a między otworem a rowkiem nic nie zostaje.
    for (const d of [32, 28, 36]) {
      chooseHoles({ solid: solid().id, ids: [1] }); type('EDYTUJOTWOR'); holdChange({ d, depth: null }, true); type('EDYTUJOTWOR'); await settle();
      expect(features().map(text).sort()).toEqual(['Rowek w piaście 8×3,3', `Ø${d}`]); expect(hub().id).toBe(id); expect(outer()).toBeCloseTo(d / 2 + 3.3, 6); expect(inner()).toBeLessThan(Math.sqrt(d * d / 4 - 16));
      expect(solid().shape.volume! / 25).toBeCloseTo(disc / 25 - (Math.PI * d * d) / 4 - slot(d / 2), 2);
    }
    expect(log.at(-1)).toContain('10×8'); doc.undo(); expect(features().map(text)).toContain('Ø28'); const vol = solid().shape.volume!;
    type('PRZESUNOTWOR', '0,0', '5,-3'); await settle(); expect(features().map(text).sort()).toEqual(['Rowek w piaście 8×3,3', 'Ø28']); expect([hub().at.x, hub().at.y + hub().slot!.length / 2]).toEqual([expect.closeTo(5, 6), expect.closeTo(-3 + 17.3, 6)]); expect(solid().shape.volume!).toBeCloseTo(vol, 1);
    // Za mały otwór: odmowa i bryła bez żadnej zmiany.
    { const was = JSON.stringify(snapshot(doc)); chooseHoles({ solid: solid().id, ids: [1] }); type('EDYTUJOTWOR'); holdChange({ d: 7, depth: null }, true); type('EDYTUJOTWOR'); await settle(); expect(log.at(-1)).toContain('za szeroki'); expect(JSON.stringify(snapshot(doc))).toBe(was); }
    // Obrót biegnie wokół osi otworu.
    type('PRZESUNOTWOR', '5,12.5', 'K', '180'); await settle(); expect([hub().at.x - hub().slot!.length / 2, hub().at.y]).toEqual([expect.closeTo(5 - 17.3, 6), expect.closeTo(-3, 6)]); expect(text(hub())).toBe('Rowek w piaście 8×3,3'); expect(solid().shape.volume!).toBeCloseTo(vol, 1);
    // Bez otworu to już zwykłe wycięcie.
    type('USUNOTWOR', '5,-10', ''); await settle(); expect(features()).toHaveLength(1); expect(text(features()[0]!)).toMatch(/^Okno/);
  });

  it('odmowy', async () => {
    holdPocket(free(30, 8, 5)); type('KIESZEN'); await answer('200,200'); expect(log.at(-1)).toContain('nie ma bryły'); cad.cancel(); expect(features()).toEqual([]);
  });
});

describe('te same polecenia co dla otworów', () => {
  beforeEach(() => mill(free(24, 8, 5), '30,30'));

  it('przesunięcie, obrót, zmiana i usunięcie', async () => {
    type('PRZESUNOTWOR', '30,30', '50,40'); await settle(); expect(xy(features()[0]!)).toEqual([50, 40]);
    type('PRZESUNOTWOR', '50,40', 'K', '90'); await settle(); expect(features()[0]!.slot!.u).toMatchObject({ x: expect.closeTo(0, 9), y: expect.closeTo(1, 9) }); expect(xy(features()[0]!)).toEqual([50, 40]);
    chooseHoles({ solid: solid().id, ids: [1] }); type('EDYTUJOTWOR'); holdChange({ d: 10, depth: 6, slot: { length: 30, r: 5 } }, true); type('EDYTUJOTWOR'); await settle(); expect(features().map(text)).toEqual(['Rowek 10×30, gł. 6']); expect(features()[0]!.slot!.u.y).toBeCloseTo(1, 9);
    type('USUNOTWOR', '50,40', ''); await settle(); expect(features()).toEqual([]); expect(solid().shape.volume!).toBeCloseTo(120 * 80 * 20, 4);
  });

  it('szyk: siatka i okrąg, w okręgu rowki obracają się', async () => {
    type('SZYKOTWOROW', '30,30', 'P', '3', '30', '1', ''); await settle(); expect(features()).toHaveLength(3); expect(setOf(features(), 1)?.members).toHaveLength(3);
    // Rowki 8×24 co 20 mm w rzędzie nachodziłyby na siebie, a w kolumnie już nie.
    doc.undo(); type('SZYKOTWOROW', '30,30', 'P', '3', '20'); expect(log.at(-1)).toContain('nachodzi'); type('30', '2', '12', ''); await settle(); expect(features()).toHaveLength(6);
    doc.undo(); type('SZYKOTWOROW', '30,30', 'K', '60,30', '4', ''); await settle();
    const turned = features().filter((f) => Math.abs(f.slot!.u.y) > 0.999); expect(features().length).toBeGreaterThan(2); expect(turned.length).toBeGreaterThan(0);
  });

  it('panel, plik i cofanie', () => {
    const raw = save(doc); expect(JSON.parse(raw).version).toBe(17);
    const back = new Drawing(); back.load(parse(raw)); expect(JSON.stringify(snapshot(back))).toBe(JSON.stringify(snapshot(doc)));
    for (const slot of [undefined, { length: 5 }, { u: { x: 1, y: 0, z: 0 }, length: -1, r: 1 }, { u: { x: 1, y: 0, z: 0 }, length: 5, r: 1, use: 'x' }]) { const p = JSON.parse(raw); p.shapes[0].features[0].slot = slot; expect(parse(JSON.stringify(p)).entities.some((e) => e.type === 'solid')).toBe(false); }
  });
});

describe('na arkuszu', () => {
  beforeEach(async () => {
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id);
    // Skala 1:1; płyta na rzucie z góry: x od 140 do 260, y od 110 do 190.
    type('RZUTY', 'S', '1', 'P', '200,240', 'G', '200,150', ''); await updater.ready();
    await mill(free(24, 8, 5), '170,140');
  });

  it('opis, tabela i wymiary idą za rowkiem', async () => {
    type('OPISOTWORU', '170,141', '130,100', ''); type('TABELAOTWOROW', '', '300,280');
    const note = () => [...doc.entitiesOf(page()).values()].find((e): e is LeaderEnt => e.type === 'leader')!; const rows = () => [...doc.entitiesOf(page()).values()].flatMap((e) => (e.type === 'holes' ? (e as HoleTableEnt).rows : []));
    expect(note().text).toBe('Rowek 8×24, gł. 5'); expect(rows()).toMatchObject([{ name: 'A1', x: expect.closeTo(30, 6), y: expect.closeTo(30, 6), text: 'Rowek 8×24, gł. 5' }]);
    // Rozstaw środków łuków.
    type('DLI', '162,140', '178,140', '170,155'); const dim = () => [...doc.entitiesOf(page()).values()].find((e): e is DimEnt => e.type === 'dim')!; expect(dimValue(dim())).toBeCloseTo(16, 6); expect(dim().links).toBeDefined();
    chooseHoles({ solid: solid().id, ids: [1] }); type('EDYTUJOTWOR'); holdChange({ d: 8, depth: 5, slot: { length: 34, r: 4 } }, true); type('EDYTUJOTWOR'); await settle();
    expect(dimValue(dim())).toBeCloseTo(26, 6); expect(note().text).toBe('Rowek 8×34, gł. 5'); expect(rows()[0]!.text).toBe('Rowek 8×34, gł. 5');
    type('PRZESUNOTWOR', '170,140', '180,150'); await settle(); expect(rows()[0]).toMatchObject({ x: expect.closeTo(40, 6), y: expect.closeTo(40, 6) }); expect(dimValue(dim())).toBeCloseTo(26, 6); expect(dim().a.y).toBeCloseTo(150, 6);
  });

  it('strzałka zostaje na obrysie, gdy rowek zmienia rozmiar i miejsce', async () => {
    const notes = () => [...doc.entitiesOf(page()).values()].filter((e): e is LeaderEnt => e.type === 'leader');
    // Opisy dookoła rowka: strzałki trafiają w boki i w łuki.
    for (let a = 10; a < 360; a += 40) type('OPISOTWORU', '170,141', `${170 + 45 * Math.cos((a * Math.PI) / 180)},${140 + 45 * Math.sin((a * Math.PI) / 180)}`, '');
    expect(notes()).toHaveLength(9);
    const onEdge = () => { const f = features()[0]!; for (const e of notes()) { const q = inSlot(f, { x: e.tips[0]!.x - 140, y: e.tips[0]!.y - 110, z: 20 }); expect(e.text).toBe(text(f)); expect(toOutline(f, q.x, q.y)).toBeCloseTo(0, 4); } };
    for (const [d, length, r] of [[5, 14, 2.5], [12, 30, 6], [6, 20, 1], [9, 31, 4.5]] as const) {
      chooseHoles({ solid: solid().id, ids: [1] }); type('EDYTUJOTWOR'); holdChange({ d, depth: 5, slot: { length, r } }, true); type('EDYTUJOTWOR'); await settle();
      onEdge();
    }
    type('PRZESUNOTWOR', '170,140', '205,155'); await settle(); expect(xy(features()[0]!)).toEqual([65, 45]); onEdge();
    type('PRZESUNOTWOR', '205,155', 'K', '70'); await settle(); expect(features()[0]!.slot!.u.x).toBeCloseTo(Math.cos((70 * Math.PI) / 180), 9); onEdge();
  });

  it('wyrwanie przechodzi przez rowek', async () => {
    type('WYRWANIE', '155,233', '187,256', ''); await settle();
    const e = [...doc.entitiesOf(page()).values()].find((x) => x.type === 'view' && x.cutouts)!; expect(e.type === 'view' && e.cutouts![0]!.hole).toEqual([solid().id, 1]);
  });
});

import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { chooseHoles, holdChange, targetHole } from '../src/commands/holeEdit';
import { holdHole } from '../src/commands/holes';
import { Drawing } from '../src/document/document';
import { addLayout } from '../src/document/layout';
import type { DimEnt, Feature, LeaderEnt, SolidEnt } from '../src/document/types';
import { viewsOf } from '../src/document/viewSet';
import { I3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);

let doc: Drawing; let sel: Selection; let cad: CommandManager; let log: string[]; let updater: ViewUpdater; let shown: string[];
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const settle = async () => { for (let i = 0; i < 40 && cad.active; i++) await new Promise((r) => setTimeout(r, 5)); await updater.ready(); };
const solids = () => [...doc.entitiesOf(0).values()].filter((e): e is SolidEnt => e.type === 'solid').sort((a, b) => a.id - b.id);
const features = (k = 0): readonly Feature[] => solids()[k]!.shape.features ?? [];
const M8: HoleSpec = { d: 6.8, depth: null, thread: { name: 'M8', d: 8, core: 6.8, length: null } };
const box = (w: number, d: number, h: number) => runJob(oc, { op: 'box', w, d, h }).shapes![0]!;
const views = () => viewsOf(doc, doc.layoutList[0]!.id);
const look = (l: string) => views().find((e) => e.look === l && !e.section && !e.detail)!;
const notes = () => [...doc.entitiesOf(doc.layoutList[0]!.id).values()].filter((e): e is LeaderEnt => e.type === 'leader');
const sheet = async () => { const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id); type('RZUTY', 'S', '1', 'P', '100,220', 'G', '100,120', 'L', '220,220', ''); await updater.ready(); };

beforeEach(() => {
  doc = new Drawing(); sel = new Selection(doc); log = []; shown = [];
  const view = new View(); view.width = 1000; view.height = 700; view.center = v(30, 20); view.scale = 5;
  doc.onNotice((m) => log.push(m));
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: (a) => shown.push(a), changed: () => {}, solve }, COMMANDS);
  holdHole(null); chooseHoles(null);
  // Płyta 60 × 40 × 20; w skali 1:1 widok z góry zajmuje na arkuszu 70..130 × 100..140.
  doc.transact('t', (tx) => tx.add({ type: 'solid', shape: box(60, 40, 20), m: I3 }));
});

const drill = async (spec: HoleSpec, ...at: string[]) => { holdHole(spec); type('OTWOR', ...at, ''); await settle(); };
const edit = async (at: string, spec: HoleSpec, all = true) => { type('EDYTUJOTWOR', at); holdChange(spec, all); type('EDYTUJOTWOR'); await settle(); };
const M10: HoleSpec = { d: 8.5, depth: null, thread: { name: 'M10', d: 10, core: 8.5, length: null } };
const names = (k = 0) => features(k).map((f) => f.thread?.name ?? `Ø${f.d}`);
const dims = (space: number) => [...doc.entitiesOf(space).values()].filter((e): e is DimEnt => e.type === 'dim');
const four = () => drill(M8, '10,10', '50,10', '10,30', '50,30');

describe('EDYTUJOTWOR', () => {
  beforeEach(four);

  it('wskazany otwór otwiera okno z jego wymiarami, a zapis zmienia wszystkie jednakowe jednym krokiem', async () => {
    const before = JSON.stringify(snapshot(doc));
    type('EDYTUJOTWOR', '50,10');
    expect(shown.at(-1)).toBe('hole-edit'); expect(cad.active).toBeNull();
    expect(targetHole(doc)).toEqual({ spec: { d: expect.closeTo(6.8, 9), depth: null, thread: { name: 'M8', d: 8, core: 6.8, length: null } }, text: '4× M8', count: 4 });
    holdChange(M10, true); type('EDYTUJOTWOR'); await settle();
    expect(names()).toEqual(['M10', 'M10', 'M10', 'M10']); expect(log.at(-1)).toBe('Zmieniono: 4× M10');
    expect(solids()[0]!.shape.volume!).toBeCloseTo(48000 - 4 * Math.PI * 4.25 ** 2 * 20, 1);
    doc.undo(); expect(JSON.stringify(snapshot(doc))).toBe(before);
  });

  it('można zmienić tylko wskazany', async () => {
    await edit('50,10', M10, false);
    expect(features().map((f) => [f.at.x, f.at.y, f.thread!.name])).toEqual([[10, 10, 'M8'], [50, 10, 'M10'], [10, 30, 'M8'], [50, 30, 'M8']]);
    expect(log.at(-1)).toBe('Zmieniono: M10');
  });

  it('sama zmiana gwintu nie rusza kształtu', async () => {
    const { brep } = solids()[0]!.shape;
    await edit('10,10', { d: 6.8, depth: null, thread: { name: 'M8', d: 8, core: 6.8, length: 12 } });
    expect(solids()[0]!.shape.brep).toBe(brep); expect(features().every((f) => f.thread!.length === 12)).toBe(true);
    await edit('10,10', { d: 6.8, depth: null });
    expect(solids()[0]!.shape.brep).toBe(brep); expect(names()).toEqual(['Ø6.8', 'Ø6.8', 'Ø6.8', 'Ø6.8']);
  });

  it('porzucone okno niczego nie zostawia', () => {
    type('EDYTUJOTWOR', '10,10'); type('EDYTUJOTWOR');
    expect(cad.active).not.toBeNull(); cad.cancel();
    expect(names()).toEqual(['M8', 'M8', 'M8', 'M8']);
  });

  it('obok otworu i w bloku mówi, co zrobić', () => {
    type('EDYTUJOTWOR', '30,20');
    expect(log.at(-1)).toContain('nie ma otworu'); cad.cancel();
    const e = solids()[0]!;
    doc.transact('b', (tx) => { tx.setBlock({ name: 'Płyta', base: v(0, 0), entities: [e] }); tx.erase(e.id); tx.add({ type: 'insert', block: 'Płyta', p: v(100, 0), sx: 1, sy: 1, rot: 0 }); });
    type('EDYTUJOTWOR', '110,10');
    expect(log.at(-1)).toContain('BEDIT'); cad.cancel();
  });

  it('z panelu bez wskazywania, a otwory z pliku bez numerów też działają', async () => {
    const e = solids()[0]!;
    doc.transact('s', (tx) => tx.replace({ ...e, shape: { ...e.shape, features: e.shape.features!.map(({ id: _, ...f }) => f) } }));
    chooseHoles({ solid: e.id, ids: [2, 1] }); type('EDYTUJOTWOR');
    expect(shown.at(-1)).toBe('hole-edit');
    holdChange(M10, true); type('EDYTUJOTWOR'); await settle();
    expect(names().sort()).toEqual(['M10', 'M10', 'M8', 'M8']);
  });

  it('gwint na wałku zmienia długość i skok albo znika', async () => {
    doc.transact('t', (tx) => { tx.erase(solids()[0]!.id); tx.add({ type: 'solid', shape: { ...runJob(oc, { op: 'cylinder', r: 10, h: 60 }).shapes![0]!, features: [{ kind: 'stud', id: 1, at: { x: 0, y: 0, z: 60 }, dir: { x: 0, y: 0, z: -1 }, d: 20, depth: 60, thread: { name: 'M20', d: 20, core: 17.3, length: 25 } }] }, m: I3 }); });
    type('EDYTUJOTWOR', '0,0', 'D', '30'); await settle();
    expect(features()[0]!.thread).toMatchObject({ name: 'M20×1,5', length: 30 }); expect(features()[0]!.id).toBe(1);
    type('EDYTUJOTWOR', '0,0', 'U'); await settle();
    expect(solids()[0]!.shape.features).toBeUndefined();
  });
});

describe('PRZESUNOTWOR', () => {
  beforeEach(four);

  it('w modelu: na wskazane miejsce albo o odległość od punktu', async () => {
    type('PRZESUNOTWOR', '10,10', '20,12'); await settle();
    expect(features()[0]).toMatchObject({ id: 1, at: { x: expect.closeTo(20, 9), y: expect.closeTo(12, 9) } });
    type('PRZESUNOTWOR', '20,12', 'O', '60,40', '-15; -10'); await settle();
    expect(features()[0]!.at).toMatchObject({ x: expect.closeTo(45, 9), y: expect.closeTo(30, 9) });
    expect(log.at(-1)).toMatch(/^Przesunięto: M8 o /);
  });

  it('wszystkie jednakowe razem', async () => {
    type('PRZESUNOTWOR', '10,10', 'W', '12,11'); await settle();
    expect(features().map((f) => [Math.round(f.at.x), Math.round(f.at.y)])).toEqual([[12, 11], [52, 11], [12, 31], [52, 31]]);
  });

  it('na rzucie z boku przesuwa się tylko w poprzek osi', async () => {
    await sheet();
    // Z przodu otwór 50,10 i 50,30 pokrywają się; wskazujemy oś przy x = 120.
    type('PRZESUNOTWOR', '120,222', '115,228'); await settle();
    const moved = features().filter((f) => Math.abs(f.at.x - 45) < 1e-6);
    expect(moved).toHaveLength(1); expect(moved[0]!.at.z).toBeCloseTo(20, 6);
  });

  it('poza bryłę się nie da i nic się nie zmienia', async () => {
    const before = JSON.stringify(snapshot(doc));
    type('PRZESUNOTWOR', '10,10', '200,200'); await settle();
    expect(log.at(-1)).toContain('nie ma materiału'); expect(JSON.stringify(snapshot(doc))).toBe(before);
  });
});

describe('USUNOTWOR', () => {
  beforeEach(four);

  it('kilka wskazanych naraz, a drugie wskazanie rezygnuje', async () => {
    type('USUNOTWOR', '10,10', '50,10', '50,30', '50,10', ''); await settle();
    expect(features().map((f) => [f.at.x, f.at.y])).toEqual([[50, 10], [10, 30]]);
    expect(log.at(-1)).toBe('Usunięto: 2× M8');
  });

  it('wszystkie jednakowe i mieszane', async () => {
    await drill({ d: 5, depth: 8 }, '30,20');
    type('USUNOTWOR', '10,10', 'W', '30,20', ''); await settle();
    expect(solids()[0]!.shape.features).toBeUndefined(); expect(solids()[0]!.shape.volume!).toBeCloseTo(48000, 3);
    expect(log.at(-1)).toBe('Usunięto: 4× M8, Ø5×8');
  });

  it('z panelu od razu całą grupę', async () => {
    chooseHoles({ solid: solids()[0]!.id, ids: [1, 2, 3, 4] }); type('USUNOTWOR'); await settle();
    expect(solids()[0]!.shape.features).toBeUndefined();
  });
});

describe('ROZPOZNAJOTWORY', () => {
  const cut = (r: number, h: number, x: number, y: number, z: number) => { const e = solids()[0]!; const shape = runJob(oc, { op: 'subtract', a: [{ brep: e.shape.brep!, m: I3, ...(e.shape.features && { features: e.shape.features }) }], b: [{ brep: runJob(oc, { op: 'cylinder', r, h }).shapes![0]!.brep!, m: [1, 0, 0, 0, 1, 0, 0, 0, 1, x, y, z] }] }).shapes![0]!; doc.transact('c', (tx) => tx.replace({ ...e, shape })); };

  it('dodaje otwory wycięte walcem, bez zmiany kształtu i jednym krokiem cofania', async () => {
    cut(3.4, 20, 10, 10, 0); cut(3.4, 20, 50, 10, 0); cut(5, 8, 30, 25, 12);
    const before = JSON.stringify(snapshot(doc)); const { brep } = solids()[0]!.shape;
    type('ROZPOZNAJOTWORY'); await settle();
    expect(log.at(-1)).toBe('Rozpoznano otwory: 2× Ø6,8, Ø10×8'); expect(features()).toHaveLength(3); expect(solids()[0]!.shape.brep).toBe(brep);
    doc.undo(); expect(JSON.stringify(snapshot(doc))).toBe(before);
    type('ROZPOZNAJOTWORY'); await settle(); type('ROZPOZNAJOTWORY'); await settle();
    expect(log.at(-1)).toContain('nie ma'); expect(features()).toHaveLength(3);
  });

  it('tylko zaznaczona bryła, a znane gwinty zostają', async () => {
    await drill(M8, '10,10'); cut(3, 20, 50, 10, 0);
    const other = doc.transact('t', (tx) => tx.add({ type: 'solid', shape: runJob(oc, { op: 'subtract', a: [{ brep: box(20, 20, 20).brep!, m: I3 }], b: [{ brep: runJob(oc, { op: 'cylinder', r: 4, h: 20 }).shapes![0]!.brep!, m: [1, 0, 0, 0, 1, 0, 0, 0, 1, 10, 10, 0] }] }).shapes![0]!, m: [1, 0, 0, 0, 1, 0, 0, 0, 1, 100, 0, 0] })) as SolidEnt;
    sel.replace([solids()[0]!.id]); type('ROZPOZNAJOTWORY'); await settle();
    expect(names()).toEqual(['M8', 'Ø6']); expect((doc.entities.get(other.id) as SolidEnt).shape.features).toBeUndefined();
  });

  it('wskazanie nierozpoznanego otworu podpowiada polecenie', () => {
    cut(3.4, 20, 10, 10, 0);
    type('EDYTUJOTWOR', '10,10'); expect(log.at(-1)).toContain('ROZPOZNAJOTWORY'); cad.cancel();
  });
});

describe('opisy i wymiary idą za otworem', () => {
  beforeEach(async () => { await four(); await sheet(); });
  const back = () => doc.activate(doc.layoutList[0]!.id);

  it('przesunięty otwór zabiera wymiar i opis, a cofnięcie oddaje je co do bajta', async () => {
    // Otwór 10,10 leży w 80,110; wymiar od lewej krawędzi do jego środka.
    type('DLI', '70,100', '80,110', '75,90'); type('OPISOTWORU', '80,110', '60,80', '');
    const before = JSON.stringify(snapshot(doc));
    type('PRZESUNOTWOR', '80,110', '87,112'); await settle();
    const [d] = dims(doc.active);
    expect(d!.b).toMatchObject({ x: expect.closeTo(87, 6), y: expect.closeTo(112, 6) }); expect(d!.a).toMatchObject({ x: expect.closeTo(70, 6) });
    expect(Math.hypot(notes()[0]!.tips[0]!.x - 87, notes()[0]!.tips[0]!.y - 112)).toBeCloseTo(3.4, 6); expect(notes()[0]!.text).toBe('4× M8');
    doc.undo(); await updater.ready(); back(); await updater.ready();
    expect(JSON.stringify(snapshot(doc))).toBe(before);
  });

  it('zamiana miejscami nie myli otworów', async () => {
    // Nowe miejsce leży tuż przy innym otworze: najbliższy punkt byłby pomyłką.
    type('DLI', '70,100', '80,110', '75,90'); type('DLI', '130,100', '120,110', '125,90');
    type('PRZESUNOTWOR', '80,110', '110,110'); await settle();
    type('PRZESUNOTWOR', '120,110', '80,110'); await settle();
    expect(dims(doc.active).map((d) => Math.round(d.b.x))).toEqual([110, 80]);
  });

  it('średnica rośnie razem z otworem', async () => {
    const top = look('top');
    doc.transact('d', (tx) => tx.add({ type: 'dim', kind: 'diameter', a: v(80, 110), b: v(83.4, 110), at: v(90, 118), links: { a: top.id } }));
    const [d] = dims(doc.active);
    await edit('80,110', M10);
    const now = dims(doc.active)[0]!;
    expect(Math.hypot(now.b.x - now.a.x, now.b.y - now.a.y)).toBeCloseTo(4.25, 6); expect(now.id).toBe(d!.id);
  });

  it('usunięty otwór oddaje swój opis najbliższemu takiemu samemu, a ostatni zostawia go w spokoju', async () => {
    type('OPISOTWORU', '80,110', '60,80', '');
    const { at } = notes()[0]!;
    type('USUNOTWOR', '80,110', ''); await settle();
    expect(notes()[0]!.text).toBe('3× M8'); expect(notes()[0]!.at).toEqual(at);
    expect(Math.hypot(notes()[0]!.tips[0]!.x - 80, notes()[0]!.tips[0]!.y - 130)).toBeCloseTo(3.4, 6);
    type('USUNOTWOR', '80,130', 'W', ''); await settle();
    expect(log.some((l) => l.includes('Odnośnik został na miejscu'))).toBe(true);
  });

  it('wymiar do usuniętego otworu nie przeskakuje na inny', async () => {
    type('DLI', '70,100', '80,110', '75,90');
    const d = dims(doc.active)[0]!;
    type('USUNOTWOR', '80,110', ''); await settle();
    expect(dims(doc.active)[0]!.b).toEqual(d.b);
  });

  it('wymiar do jedynego otworu też nie przeskakuje, gdy otwór znika', async () => {
    type('USUNOTWOR', '80,110', '80,130', '120,130', ''); await settle();
    type('DLI', '70,100', '120,110', '75,90');
    const d = dims(doc.active)[0]!;
    type('USUNOTWOR', '120,110', ''); await settle();
    expect(solids()[0]!.shape.features).toBeUndefined(); expect(dims(doc.active)[0]!.b).toEqual(d.b);
  });

  it('w modelu tak samo, w tym samym kroku cofania', async () => {
    doc.activate(0);
    type('DLI', '0,0', '10,10', '5,-8'); type('OPISOTWORU', '10,10', '-15,-15', '');
    const before = JSON.stringify(snapshot(doc));
    type('PRZESUNOTWOR', '10,10', '18,14'); await settle();
    expect(dims(0)[0]!.b).toMatchObject({ x: expect.closeTo(18, 6), y: expect.closeTo(14, 6) });
    const n = [...doc.entities.values()].find((e): e is LeaderEnt => e.type === 'leader')!;
    expect(Math.hypot(n.tips[0]!.x - 18, n.tips[0]!.y - 14)).toBeCloseTo(3.4, 6);
    doc.undo(); expect(JSON.stringify(snapshot(doc))).toBe(before);
  });

  it('po zapisie i otwarciu pliku nadal idą za otworem', async () => {
    type('DLI', '70,100', '80,110', '75,90');
    const text = save(doc);
    doc.load(parse(text)); back(); await updater.ready();
    expect(save(doc)).toBe(text);
    type('PRZESUNOTWOR', '80,110', '110,111'); await settle();
    expect(dims(doc.active)[0]!.b).toMatchObject({ x: expect.closeTo(110, 6), y: expect.closeTo(111, 6) });
  });
});

import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { Drawing } from '../src/document/document';
import { addLayout } from '../src/document/layout';
import { box3, solidSize } from '../src/document/solid';
import type { Draft, Entity, SolidEnt } from '../src/document/types';
import { I3 } from '../src/geometry/mat3d';
import { type Vec, v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { save } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { Job, JobResult } from '../src/kernel/protocol';
import { boxShape } from './shapes';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);

let doc: Drawing;
let sel: Selection;
let cad: CommandManager;
let log: string[];
let cancelled: number;
/** Zatrzymuje silnik, żeby dało się sprawdzić, co dzieje się w trakcie liczenia. */
let hold: Promise<void> | null;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => { await hold; return runJob(oc, job); })(), cancel: () => { cancelled++; } });

const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const done = async () => { for (let i = 0; i < 50 && cad.ask?.kind === 'wait'; i++) await new Promise((r) => setTimeout(r, 1)); };
const all = () => [...doc.entities.values()];
const solids = () => all().filter((e): e is SolidEnt => e.type === 'solid').sort((a, b) => a.id - b.id);
const add = (...d: Draft[]): Entity[] => doc.transact('t', (tx) => tx.addMany(d));
const line = (x1: number, y1: number, x2: number, y2: number): Draft => ({ type: 'line', a: v(x1, y1), b: v(x2, y2) });
const rect = (x: number, y: number, w: number, h: number): Draft => ({ type: 'polyline', closed: true, pts: [v(x, y), v(x + w, y), v(x + w, y + h), v(x, y + h)] });
const circle = (c: Vec, r: number): Draft => ({ type: 'circle', c, r });
const volumes = () => solids().map((e) => solidSize(e).volume);
const pick = (...e: Entity[]) => sel.replace(e.map((x) => x.id));

beforeEach(() => {
  doc = new Drawing();
  sel = new Selection(doc);
  log = [];
  cancelled = 0;
  hold = null;
  const view = new View();
  view.width = view.height = 4000;
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
});

describe('bryły z obrysów', () => {
  it('wyciągnięcie: wyspa staje się otworem, obrys zostaje, jedno undo cofa wszystko', async () => {
    pick(...add(rect(0, 0, 100, 50), circle(v(30, 25), 10)));
    const before = save(doc);
    type('EXT', '20');
    await done();
    expect(volumes()).toHaveLength(1);
    expect(volumes()[0]! / (100000 - 2000 * Math.PI)).toBeCloseTo(1, 6);
    expect(all()).toHaveLength(3);
    expect(cad.active).toBeNull();
    doc.undo();
    expect(save(doc)).toBe(before);
    doc.redo();
    expect(solids()).toHaveLength(1);
  });
  it('obrys z osobnych linii i łuku, elipsa, kreskowanie i wskazanie punktem', async () => {
    pick(...add(line(0, 0, 10, 0), line(10, 0, 10, 10), line(10, 10, 0, 10), { type: 'arc', c: v(0, 5), r: 5, a0: Math.PI / 2, a1: (3 * Math.PI) / 2 }));
    type('EXT', '2');
    await done();
    expect(volumes()[0]! / (200 + 25 * Math.PI)).toBeCloseTo(1, 6);
    pick(...add({ type: 'ellipse', c: v(100, 0), major: v(0, 20), ratio: 0.5, t0: 0, t1: 2 * Math.PI }));
    type('EXT', '1');
    await done();
    expect(volumes()[1]! / (200 * Math.PI)).toBeCloseTo(1, 6);
    pick(...add({ type: 'hatch', pattern: 'SOLID', scale: 1, angle: 0, loops: [{ closed: true, pts: [v(200, 0), v(210, 0), v(210, 10), v(200, 10)] }, { closed: true, pts: [v(202, 2), v(204, 2), v(204, 4), v(202, 4)] }] }));
    type('EXT', '1');
    await done();
    expect(volumes()[2]).toBeCloseTo(96, 6);
    sel.clear();
    add(line(300, -5, 300, 15), line(310, -5, 310, 15), line(295, 0, 315, 0), line(295, 10, 315, 10));
    type('EXT', 'P', '305,5', '3');
    await done();
    expect(volumes()[3]).toBeCloseTo(300, 6);
  });
  it('wyspa w wyspie to osobna bryła', async () => {
    pick(...add(circle(v(0, 0), 30), circle(v(0, 0), 20), circle(v(0, 0), 10)));
    type('EXT', '1');
    await done();
    expect(volumes().map((x) => Math.round(x / Math.PI)).sort((a, b) => a - b)).toEqual([100, 500]);
  });
  it('w dół, na bieżącą warstwę, a otwarty obrys daje wyjaśnienie', async () => {
    doc.transact('w', (tx) => { tx.setLayer({ ...doc.layers.get('0')!, name: 'Bryły' }); tx.set({ currentLayer: 'Bryły' }); });
    pick(...add({ ...rect(0, 0, 10, 10), layer: '0' }));
    type('EXT', '-5');
    await done();
    expect(box3(solids()[0]!)).toMatchObject({ minZ: -5, maxZ: 0 });
    expect(solids()[0]!.layer).toBe('Bryły');
    pick(...add(line(0, 0, 5, 5)));
    type('EXT');
    expect(cad.active).toBeNull();
    expect(log.at(-1)).toMatch(/zamknięt/);
  });
  it('obrót wokół osi', async () => {
    pick(...add(rect(10, 0, 10, 5)));
    type('REV', '0,0', '0,10', '');
    await done();
    expect(volumes()[0]! / (1500 * Math.PI)).toBeCloseTo(1, 6);
    pick(all()[0]!);
    type('REV', '0,0', '0,10', '90');
    await done();
    expect(volumes()[1]! / (375 * Math.PI)).toBeCloseTo(1, 6);
  });
  it('bryły podstawowe w podanym miejscu', async () => {
    type('BOX', '50,50', '40,70', '5');
    await done();
    expect(box3(solids()[0]!)).toMatchObject({ minX: 40, maxX: 50, minY: 50, maxY: 70, minZ: 0, maxZ: 5 });
    type('CYL', '10,20', '5', '-8');
    await done();
    expect(volumes()[1]! / (200 * Math.PI)).toBeCloseTo(1, 6);
    expect(box3(solids()[1]!).minZ).toBeCloseTo(-8);
    type('SPHERE', '0,0', '3');
    await done();
    expect(volumes()[2]! / (36 * Math.PI)).toBeCloseTo(1, 6);
  });
});

describe('składanie i położenie', () => {
  const two = async () => { type('BOX', '0,0', '10,10', '10'); await done(); type('BOX', '5,0', '15,10', '10'); await done(); sel.clear(); };
  it('suma, różnica i część wspólna zastępują bryły wynikiem', async () => {
    for (const [cmd, want] of [['UNION', 1500], ['INTERSECT', 500]] as const) {
      doc = new Drawing(); sel = new Selection(doc); cad = new CommandManager({ doc, view: new View(), selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
      await two();
      const [first] = solids();
      pick(...solids());
      type(cmd);
      await done();
      expect(volumes()).toHaveLength(1);
      expect(volumes()[0]).toBeCloseTo(want, 5);
      expect(solids()[0]!.id).toBe(first!.id);
      doc.undo();
      expect(volumes()).toHaveLength(2);
    }
    const [a, b] = solids();
    type('SUBTRACT');
    pick(a!);
    type('');
    expect(sel.size).toBe(0);
    pick(b!);
    type('');
    await done();
    expect(volumes()[0]).toBeCloseTo(500, 5);
    expect(box3(solids()[0]!)).toMatchObject({ minX: 0, maxX: 5 });
  });
  it('po przesunięciu i obrocie liczy się nowe położenie', async () => {
    await two();
    pick(solids()[1]!);
    type('MZ', '4');
    expect(box3(solids()[1]!)).toMatchObject({ minZ: 4, maxZ: 14 });
    pick(...solids());
    type('INTERSECT');
    await done();
    expect(volumes()[0]).toBeCloseTo(300, 5);
    pick(solids()[0]!);
    type('R3', 'X', '0,0', '90');
    expect(box3(solids()[0]!).maxZ).toBeCloseTo(10);
    expect(box3(solids()[0]!).minY).toBeCloseTo(-10);
  });
  it('błąd silnika zostawia rysunek bez zmian i mówi dlaczego', async () => {
    type('BOX', '0,0', '10,10', '10'); await done();
    type('BOX', '50,0', '60,10', '10'); await done();
    const before = save(doc);
    const at = doc.revision;
    pick(...solids());
    type('INTERSECT');
    await done();
    expect(save(doc)).toBe(before);
    expect(doc.revision).toBe(at);
    expect(log.at(-1)).toMatch(/części wspólnej/);
    expect(cad.active).toBeNull();
  });
  it('siatka z obcego pliku nie bierze udziału w składaniu', async () => {
    const { brep: _, ...mesh } = boxShape(5, 5, 5);
    const made = add({ type: 'solid', shape: mesh, m: I3 }, { type: 'solid', shape: mesh, m: I3 });
    pick(...made);
    type('UNION');
    expect(cad.active).toBeNull();
    expect(log.at(-1)).toMatch(/siatk/i);
  });
});

describe('zaokrąglenia i fazy krawędzi', () => {
  const cube = async (x = 0) => { type('BOX', `${x},0`, `${x + 10},10`, '10'); await done(); return solids().at(-1)!; };
  const upright = (e: SolidEnt) => e.shape.edges.flatMap((l, i) => (l.length === 6 && Math.abs(l[2]! - l[5]!) > 1 ? [i] : []));
  const edge = (e: SolidEnt, i: number) => cad.answer({ t: 'edge', e, i });
  it('wskazane krawędzie, liczba zmienia promień, ponowne kliknięcie odznacza, jedno undo', async () => {
    const c = await cube();
    const m = c.m;
    const before = save(doc);
    type('FE', '2');
    const [a, b] = upright(c);
    edge(c, a!); edge(c, b!); edge(c, b!);
    expect(cad.ask).toMatchObject({ kind: 'edge', chosen: [{ id: c.id, i: a }] });
    type('');
    await done();
    expect(volumes()[0]! / (1000 - (1 - Math.PI / 4) * 40)).toBeCloseTo(1, 6);
    expect(solids()[0]).toMatchObject({ id: c.id, m });
    doc.undo();
    expect(save(doc)).toBe(before);
    // Następnym razem promień jest ten sam.
    type('FE');
    expect(cad.ask!.prompt).toContain('2');
    cad.cancel();
  });
  it('faza na dwóch bryłach naraz i na wszystkich krawędziach jednej', async () => {
    const [p, q] = [await cube(), await cube(50)];
    type('CE', '1');
    edge(p, upright(p)[0]!); edge(q, upright(q)[0]!);
    type('');
    await done();
    expect(volumes().map((x) => Math.round(x * 1e4) / 1e4)).toEqual([995, 995]);
    doc.undo();
    type('FE', '1', 'W');
    cad.answer({ t: 'pick', e: solids()[1]!, p: v(50, 0) });
    expect((cad.ask as unknown as { chosen: unknown[] }).chosen).toHaveLength(12);
    type('');
    await done();
    expect(volumes()[0]).toBeCloseTo(1000);
    expect(volumes()[1]).toBeLessThan(980);
  });
  it('za duży promień zostawia bryły bez zmian, nawet gdy pierwsza się udała', async () => {
    const [p, q] = [await cube(), await cube(50)];
    const before = save(doc);
    type('FE', '4.9');
    edge(p, upright(p)[0]!);
    for (const i of upright(q)) edge(q, i);
    type('R', '6', '');
    await done();
    expect(save(doc)).toBe(before);
    expect(log.at(-1)).toMatch(/za duży/);
    expect(cad.active).toBeNull();
  });
  it('zwykłe zaokrąglenie wskazane na bryle podpowiada właściwą komendę', async () => {
    const c = await cube();
    for (const [cmd, hint] of [['F', 'FE'], ['CHA', 'CE']] as const) {
      type(cmd);
      cad.answer({ t: 'pick', e: c, p: v(0, 0) });
      expect(cad.active).toBeNull();
      expect(log.at(-1)).toContain(`komenda ${hint}`);
    }
  });
  it('Enter bez krawędzi kończy, a brak brył jest wyjaśniony', async () => {
    type('FE');
    expect(cad.active).toBeNull();
    expect(log.at(-1)).toMatch(/brył/);
    await cube();
    type('FE', '');
    expect(cad.active).toBeNull();
    expect(volumes()[0]).toBeCloseTo(1000);
  });
});

describe('czekanie na silnik', () => {
  it('Esc porzuca wynik, nawet gdy silnik i tak skończy', async () => {
    let free = () => {};
    hold = new Promise((r) => { free = r; });
    type('BOX', '0,0', '10,10', '10');
    expect(cad.ask?.kind).toBe('wait');
    type('123');
    cad.click(v(0, 0));
    expect(cad.ask?.kind).toBe('wait');
    cad.cancel();
    expect(cancelled).toBe(1);
    expect(cad.active).toBeNull();
    free();
    await new Promise((r) => setTimeout(r, 20));
    expect(all()).toHaveLength(0);
  });
  it('nowa komenda w trakcie liczenia przerywa poprzednią', async () => {
    let free = () => {};
    hold = new Promise((r) => { free = r; });
    type('BOX', '0,0', '10,10', '10');
    cad.run('LINE');
    type('0,0', '5,5', '');
    free();
    await new Promise((r) => setTimeout(r, 20));
    expect(all().map((e) => e.type)).toEqual(['line']);
    doc.undo();
    expect(all()).toHaveLength(0);
  });
  it('na arkuszu brył się nie tworzy', () => {
    const l = doc.transact('a', (tx) => addLayout(doc, tx));
    doc.activate(l.id);
    type('BOX');
    expect(cad.active).toBeNull();
    expect(log.at(-1)).toMatch(/Model/);
  });
});

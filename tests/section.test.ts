import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { dimLabel } from '../src/document/dimension';
import { Drawing } from '../src/document/document';
import { measure } from '../src/document/entity';
import { LOOKS, sectionFrame } from '../src/document/looks';
import { addLayout, duplicateLayout } from '../src/document/layout';
import type { DimEnt, Draft, Entity, HatchEnt, Shape, SolidEnt, ViewEnt } from '../src/document/types';
import { viewsOf } from '../src/document/viewSet';
import { I3, shift3 } from '../src/geometry/mat3d';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { readDxf } from '../src/io/dxfRead';
import { writeDxf } from '../src/io/dxfWrite';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { Job, JobResult } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
let plate: Shape;
beforeAll(async () => {
  oc = await loadForNode();
  plate = runJob(oc, { op: 'extrude', height: 20, profiles: [{ outer: { closed: true, pts: [v(0, 0), v(100, 0), v(100, 50), v(0, 50)] }, holes: [{ closed: true, pts: [{ x: 40, y: 25, bulge: 1 }, { x: 20, y: 25, bulge: 1 }] }] }] }).shapes![0]!;
}, 30000);

let doc: Drawing;
let sel: Selection;
let cad: CommandManager;
let log: string[];
let jobs: Job[];
let updater: ViewUpdater;
const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => { jobs.push(job); return runJob(oc, job); })(), cancel: () => {} });
const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
const views = () => viewsOf(doc, doc.active);
const cuts = () => views().filter((e) => e.section);
const top = () => views().find((e) => !e.section)!;
const pick = (e: Entity) => cad.answer({ t: 'pick', e, p: v(0, 0) });
const hatches = (e: ViewEnt) => doc.views.drafts(e).filter((d) => d.type === 'hatch' && d.pattern === 'ANSI31') as (Draft & HatchEnt)[];
const area = (e: ViewEnt) => hatches(e).reduce((n, h) => n + measure({ ...h, id: 1 } as Entity, doc)!.area!, 0);
const texts = (e: ViewEnt) => doc.views.drafts(e).flatMap((d) => (d.type === 'text' ? [d.text] : []));

/** Arkusz z jednym widokiem z góry w skali 1:1 w punkcie 200,100: płyta zajmuje 150..250 × 75..125, otwór jest w 180,100. */
beforeEach(async () => {
  doc = new Drawing();
  sel = new Selection(doc);
  log = []; jobs = [];
  const view = new View();
  view.width = 1000; view.height = 700; view.center = v(210, 148); view.scale = 2;
  updater = new ViewUpdater(doc, solve, (m) => log.push(m));
  cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
  doc.transact('t', (tx) => tx.add({ type: 'solid', shape: plate, m: I3 }));
  const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false));
  doc.activate(l.id);
  type('RZUTY', 'S', '1', 'G', '200,100', '');
  await updater.ready();
});
const section = async (...rows: string[]) => { type('PRZEKROJ'); pick(top()); type(...rows); await updater.ready(); return cuts().at(-1)!; };

describe('osie przekroju', () => {
  it('przekrój postawiony w kierunku strzałek zgadza się z widokami podstawowymi', () => {
    const same = (a: object, b: object) => { for (const k of ['right', 'up', 'back'] as const) for (const c of ['x', 'y', 'z'] as const) expect((a as typeof LOOKS.front)[k][c], `${k}.${c}`).toBeCloseTo((b as typeof LOOKS.front)[k][c]); };
    same(sectionFrame(LOOKS.top, v(0, 1)), LOOKS.front);
    same(sectionFrame(LOOKS.top, v(0, -1)), LOOKS.back);
    same(sectionFrame(LOOKS.front, v(1, 0)), LOOKS.left);
    same(sectionFrame(LOOKS.front, v(-1, 0)), LOOKS.right);
    same(sectionFrame(LOOKS.front, v(0, -1)), LOOKS.top);
    same(sectionFrame(LOOKS.front, v(0, 1)), LOOKS.bottom);
    const k = Math.SQRT1_2;
    const f = sectionFrame(LOOKS.top, v(k, k));
    expect(f.up.z).toBeCloseTo(1);
    expect(f.back).toMatchObject({ x: expect.closeTo(-k), y: expect.closeTo(-k) });
  });
});

describe('wstawianie', () => {
  it('przez środek otworu: przekrój nad rzutem, w jednej linii z nim, zakreskowany i podpisany', async () => {
    const s = await section('180,100', 'H', '222,200');
    expect(s.p).toEqual({ x: 200, y: 200 });
    expect(s.section).toMatchObject({ name: 'A', parent: top().id });
    expect(hatches(s)).toHaveLength(2);
    expect(area(s)).toBeCloseTo(1600, 4);
    expect(texts(s)).toEqual(['A–A']);
    expect(texts(top())).toEqual(['A', 'A']);
    const l = doc.views.lines(top());
    // Linia przekroju wystaje 4 mm poza obrys, a strzałki stoją po stronie patrzącego.
    expect(l.marks[0]).toMatchObject({ a: { x: expect.closeTo(146), y: expect.closeTo(100) }, b: { x: expect.closeTo(254), y: expect.closeTo(100) } });
    expect(l.box.minY).toBeLessThan(90);
    expect(doc.boxOf(top().id)!.maxX).toBeGreaterThan(254);
  });
  it('odwrócony kierunek, pionowa i ukośna linia, kolejne litery', async () => {
    const back = await section('180,100', 'H', 'O', '222,200');
    expect(back.section!.back.y).toBeCloseTo(1);
    const side = await section('180,100', 'V', '350,170');
    expect(side.p).toEqual({ x: 350, y: 170 });
    expect(side.section!.name).toBe('B');
    expect(area(side)).toBeCloseTo(600, 4);
    const slant = await section('200,100', '210,110', '300,220');
    expect(slant.section!.name).toBe('C');
    // Ukośna cięciwa płyty omijająca otwór ma długość 50·√2.
    expect(area(slant)).toBeCloseTo(50 * Math.SQRT2 * 20, 3);
    expect(texts(top())).toEqual(['A', 'A', 'B', 'B', 'C', 'C']);
  });
  it('linia obok bryły, brak rzutu i przekrój przez izometrię są wyjaśnione', async () => {
    type('PRZEKROJ'); pick(top()); type('180,140', 'H');
    expect(cad.active).toBeNull();
    expect(log.at(-1)).toMatch(/nie przechodzi/);
    const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false));
    doc.activate(l.id);
    type('PRZEKROJ');
    expect(cad.active).toBeNull();
    expect(log.at(-1)).toMatch(/RZUTY/);
  });
  it('sąsiednie części kreskują się w przeciwne strony', async () => {
    const pin = runJob(oc, { op: 'cylinder', r: 10, h: 20 }).shapes![0]!;
    doc.activate(0);
    doc.transact('sworzeń', (tx) => tx.add({ type: 'solid', shape: pin, m: shift3(30, 25, 0) }));
    doc.activate(doc.layoutList[0]!.id);
    const s = await section('180,100', 'H', '200,200');
    expect(new Set(hatches(s).map((h) => h.angle))).toEqual(new Set([0, Math.PI / 2]));
    expect(area(s)).toBeCloseTo(2000, 4);
  });
});

describe('powiązania', () => {
  const solid = () => [...doc.entitiesOf(0).values()].find((e): e is SolidEnt => e.type === 'solid')!;
  it('oznaczenie chodzi za rzutem i znika z przekrojem, a cofnięcie je oddaje', async () => {
    const s = await section('180,100', 'H', '200,200');
    sel.replace([top().id]);
    type('M', '0,0', '10,5');
    expect(doc.views.lines(top()).marks[0]).toMatchObject({ a: { y: expect.closeTo(105) } });
    const at = doc.boxOf(top().id)!;
    sel.replace([s.id]);
    type('E');
    expect(doc.views.lines(top()).marks).toHaveLength(0);
    expect(doc.boxOf(top().id)!.maxX).toBeLessThan(at.maxX);
    doc.undo();
    expect(doc.views.lines(top()).marks.length).toBeGreaterThan(0);
    expect(doc.boxOf(top().id)).toMatchObject({ maxX: at.maxX });
  });
  it('zmiana bryły przelicza przekrój, a cofnięcie wraca bez silnika', async () => {
    const s = await section('180,100', 'H', '200,200');
    const n = jobs.length;
    doc.activate(0);
    doc.transact('grubsza', (tx) => tx.replace({ ...solid(), shape: runJob(oc, { op: 'box', w: 100, d: 50, h: 30 }).shapes![0]! }));
    doc.activate(doc.layoutList[0]!.id);
    await updater.ready();
    expect(area(s)).toBeCloseTo(3000, 4);
    expect(jobs.length).toBe(n + 2);
    doc.undo();
    doc.activate(doc.layoutList[0]!.id);
    await updater.ready();
    expect(area(s)).toBeCloseTo(1600, 4);
    expect(jobs.length).toBe(n + 2);
  });
  it('wymiar na przekroju mierzy bryłę, a inna skala trafia do podpisu', async () => {
    const s = await section('180,100', 'H', '200,200');
    doc.transact('skala', (tx) => tx.replace({ ...s, scale: 2 }));
    const b = doc.views.lines(cuts()[0]!).body;
    type('DLI', `${b.minX},${b.minY}`, `${b.minX},${b.maxY}`, `${b.minX - 10},200`);
    const dim = [...doc.entities.values()].find((e): e is DimEnt => e.type === 'dim')!;
    expect(dimLabel(dim, doc.settings)).toBe('20');
    expect(texts(cuts()[0]!)).toEqual(['A–A (1:2)']);
  });
  it('powielony arkusz ma własne oznaczenia, a usunięty rzut macierzysty nie psuje przekroju', async () => {
    await section('180,100', 'H', '200,200');
    const copy = doc.transact('k', (tx) => duplicateLayout(doc, tx, doc.active))!;
    const made = viewsOf(doc, copy.id);
    expect(made.find((e) => e.section)!.section!.parent).toBe(made.find((e) => !e.section)!.id);
    sel.replace([top().id]);
    type('E');
    await updater.ready();
    expect(area(cuts()[0]!)).toBeCloseTo(1600, 4);
    expect(doc.views.lines(made.find((e) => !e.section)!).marks.length).toBeGreaterThan(0);
  });
});

describe('plik i DXF', () => {
  it('przekrój wraca z pliku bez silnika, a uszkodzony jest odrzucany', async () => {
    await section('180,100', 'H', '200,200');
    const text = save(doc);
    const again = new Drawing();
    again.load(parse(text));
    expect(snapshot(again)).toEqual(snapshot(doc));
    expect(again.views.missing([again.layoutList[0]!.id])).toHaveLength(0);
    const raw = JSON.parse(text) as { layouts: { entities: { section?: { through: { z: unknown } } }[] }[] };
    raw.layouts[0]!.entities.find((e) => e.section)!.section!.through.z = null;
    expect(parse(JSON.stringify(raw)).layouts[0]!.entities).toHaveLength(1);
  });
  it('w DXF jest kreskowanie, linia przekroju i podpis', async () => {
    await section('180,100', 'H', '200,200');
    const paper = readDxf(writeDxf(doc)).layouts[0]!.entities;
    expect(paper.filter((e) => e.type === 'hatch' && e.pattern === 'ANSI31')).toHaveLength(2);
    expect(paper.filter((e) => e.type === 'hatch' && e.pattern === 'SOLID')).toHaveLength(2);
    expect(paper.flatMap((e) => (e.type === 'text' ? [e.text] : []))).toEqual(expect.arrayContaining(['A–A', 'A']));
    expect(paper.some((e) => e.linetype === 'CENTER')).toBe(true);
  });
});
